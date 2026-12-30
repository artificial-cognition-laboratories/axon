import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ConverseHost, ConverseSink, ConverseStep } from "@arcforge/types"
import type { CodexHook, InstalledT } from "./installed"
import { asked, described } from "./steps"

/** Longer than the gate a step is put to waits for a person, so that it is the gate that gives up. */
const DECIDING_SECONDS = 660

/** Where the hook finds us: in its environment, so that the hook itself is always the same one. */
const SOCKET = "AXON_CODEX_GATE"

/** What Codex runs before each step: a few words of script, passing the step to us and our answer back. No answer is a failure, and a failure refuses. */
const ASK = `const r=await fetch("http://axon/",{method:"POST",unix:process.env.${SOCKET},body:await Bun.stdin.text(),timeout:false});if(!r.ok)process.exit(1);console.log(await r.text())`

/** Bun, whichever program we are compiled into: every one of them can still be it. */
const COMMAND = `BUN_BE_BUN=1 '${process.execPath.replaceAll("'", `'\\''`)}' -e '${ASK}'`

/** TOML's strings and JSON's are one and the same. */
const HOOK = ["--enable", "hooks", "-c", `hooks.PreToolUse=[{hooks=[{type="command",command=${JSON.stringify(COMMAND)},timeout=${DECIDING_SECONDS},onFailure="block"}]}]`]

/** Asks the person something through a screen this is not. */
const SCREEN = "request_user_input"

type GateOpts = {
    installed: InstalledT
    host: ConverseHost
    tell: ConverseSink
    /** Our own tool, which the agent judges itself. */
    ours: string
}

/**
 * Gate — every step Codex means to take, put to the machine first.
 *
 * Codex asks for approval of some steps and not of others: a command it takes
 * for harmless, or one the person once allowed it, goes ahead unasked. So a
 * hook of ours runs before each of its tools and has the first word. Codex
 * runs only hooks that are trusted, and we vouch for this one alone, by its
 * hash, for this one process: the person's own stay as they left them.
 */
export async function Gate(opts: GateOpts) {
    const { host, tell } = opts
    const [ours] = (await opts.installed.hooks(HOOK, host.cwd)).filter(isOurs)
    if (!ours) throw new Error("this version of Codex does not run hooks, so nothing could be asked before it acts")
    const folder = await mkdtemp(join(tmpdir(), "axon-codex-"))
    const socket = join(folder, "gate")
    /** Steps the hook let through: Codex may still ask for approval of one, by the same id. */
    const passed = new Set<string>()
    let stopped = new AbortController()

    /** What was meant as one step may be several to the policy: a patch to three files is three. */
    async function verdict(id: string, tool: string, input: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<string | null> {
        if (tool === opts.ours) return null
        if (tool === SCREEN) return "There is no screen for that here. Ask in your reply instead."
        const steps = asked(id, tool, input, host.cwd)
        for (const step of steps) {
            const decided = await host.allow(step, signal)
            if (decided.allow) continue
            for (const one of steps) refused(one, decided.reason)
            return decided.reason
        }
        return null
    }

    /** Codex says nothing of a step it was kept from, and whoever is watching should see it was tried. */
    function refused(step: ConverseStep, reason: string): void {
        const does = described(step.tool, step.input)
        tell({ kind: "step", step: step.id, tool: step.tool, activity: does.activity, data: JSON.stringify(does.data) })
        tell({ kind: "result", step: step.id, ok: false, text: reason })
    }

    const server = Bun.serve({
        unix: socket,
        // A person may take minutes to decide.
        idleTimeout: 0,
        async fetch(request) {
            const { tool_use_id: id, tool_name: tool, tool_input: input } = await request.json() as { tool_use_id: string; tool_name: string; tool_input: Record<string, unknown> }
            const reason = await verdict(id, tool, input ?? {}, AbortSignal.any([request.signal, stopped.signal]))
            if (reason === null) passed.add(id)
            // Saying nothing is how a hook lets a step go on.
            return Response.json(reason === null ? {} : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } })
        },
        error: () => new Response(null, { status: 500 }),
    })

    return {
        /** What the program is to be started with. */
        args: [...HOOK, "-c", `hooks.state={${JSON.stringify(ours.key)}={trusted_hash=${JSON.stringify(ours.currentHash)}}}`],
        env: { [SOCKET]: socket },

        /** Thrown unless the hook is in force, from the hooks a conversation says it has: without it, steps would go unasked. */
        standing(hooks: readonly CodexHook[]): void {
            const live = hooks.find(isOurs)
            if (!live?.enabled || live.trustStatus !== "trusted") throw new Error("Codex would not run the hook that asks this machine before each step, so it was not started")
        },

        /** Whether the hook let this step through. */
        passed: (id: string): boolean => passed.has(id),

        /** The turn was stopped: nobody is going to answer what it was asking. */
        stop(): void {
            stopped.abort()
            stopped = new AbortController()
            passed.clear()
        },

        async close(): Promise<void> {
            stopped.abort()
            await server.stop(true)
            await rm(folder, { recursive: true, force: true })
        },
    }
}

export type GateT = Awaited<ReturnType<typeof Gate>>

function isOurs(hook: CodexHook): boolean {
    return hook.command === COMMAND
}
