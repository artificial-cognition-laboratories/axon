import { createWriteStream, mkdirSync } from "node:fs"
import { dirname } from "node:path"
import type { Job } from "../jobs/types"
import type { ControlRuntime } from "./meta"

/**
 * What a run hands its rendered prompt to, keyed by a control's `runtime`.
 *
 * Every runtime has one shape: a prompt and a workspace in, a session out,
 * and the ending reported later through `report`. Control sits above the
 * runtime, so adding one is one entry here and nothing else changes.
 */
export type Hand = {
    job: Job
    prompt: string
    workspace: string
    /** Who the run says it is, as `axon job --as` reads it. */
    actor: string
    timeoutMs: number
    /** Start claude with Claude in Chrome. Only controls that declare `chrome: true`. */
    chrome: boolean
    /** Where the runtime's own output goes, for a person reading why a run failed. */
    log: string
    /** Who's running, for the CLI a run calls back on. */
    env: Record<string, string>
    report: {
        finish(summary: string | null): void
        fail(reason: string): void
    }
}

export type Runtime = (hand: Hand) => Promise<{ session: string }>

type RuntimesOpts = {
    /** The daemon's runner, for the axon runtime: it boots an agent and delivers an instruction. */
    axon: (job: Job, prompt: string) => Promise<{ session: string }>
    /** The `claude` executable. A seam so tests run a stand-in. */
    claude?: string
}

export function Runtimes(opts: RuntimesOpts): Record<ControlRuntime, Runtime> {
    return {
        axon: hand => opts.axon(hand.job, hand.prompt),
        claude: hand => claude(opts.claude ?? "claude", hand),
    }
}

/**
 * Claude Code, headless: the prompt on stdin, its final message as the report.
 *
 * Returns once the process is up, as the axon runner does: a run is background
 * work, and its ending arrives on the job's log. `--output-format json` makes
 * the last message a field rather than whatever text came last, so the report
 * is what the run said it did, not its closing remark split mid-line.
 */
async function claude(binary: string, hand: Hand): Promise<{ session: string }> {
    mkdirSync(dirname(hand.log), { recursive: true })
    const log = createWriteStream(hand.log, { flags: "a" })
    const args = [binary, "-p", "--output-format", "json", "--dangerously-skip-permissions", ...(hand.chrome ? ["--chrome"] : [])]
    const child = Bun.spawn(args, { windowsHide: true,
        cwd: hand.workspace,
        env: { ...process.env, ...hand.env, AXON_ACTOR: hand.actor },
        stdin: new TextEncoder().encode(hand.prompt),
        stdout: "pipe",
        stderr: "pipe",
    })
    const timer = setTimeout(() => child.kill(), hand.timeoutMs)

    void (async () => {
        const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
        const code = await child.exited
        clearTimeout(timer)
        log.write(`== exit ${code}${child.signalCode ? ` (${child.signalCode})` : ""}\n-- stdout\n${out}\n-- stderr\n${err}\n`)
        log.end()
        if (child.signalCode) return hand.report.fail(`stopped after ${Math.round(hand.timeoutMs / 60_000)} min (${child.signalCode}); log: ${hand.log}`)
        if (code !== 0) return hand.report.fail(`claude exited ${code}; log: ${hand.log}`)
        const said = resultOf(out)
        if (said === null) return hand.report.fail(`claude's output had no result; log: ${hand.log}`)
        hand.report.finish(said)
    })().catch(cause => hand.report.fail(`${cause instanceof Error ? cause.message : String(cause)}; log: ${hand.log}`))

    return { session: `claude:${child.pid}` }
}

/** The final message of a `--output-format json` run, or null when it isn't one. */
function resultOf(out: string): string | null {
    try {
        const value = JSON.parse(out) as { result?: unknown; is_error?: unknown }
        if (value.is_error === true) return null
        return typeof value.result === "string" && value.result.trim() !== "" ? value.result.trim() : null
    } catch {
        return null
    }
}
