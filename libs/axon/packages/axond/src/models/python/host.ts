import { createInterface } from "node:readline"
import { Readable } from "node:stream"
import { err, type AxonError } from "@arcforge/err"

/** What the other side answers, one line each: another piece, the end, or why not. */
type Line = { id: number } & ({ value: unknown } | { end: true } | { fault: { kind: string; message: string } })

/** How a fault in Python is named here. Anything else is the model failing. */
const FAULTS = { input: "MODEL_INPUT_INVALID", fit: "MODEL_WILL_NOT_FIT", load: "MODEL_LOAD_FAILED", run: "MODEL_RUN_FAILED", unknown: "MODEL_NO_RUNTIME" } as const

/** The end of what it printed, kept for when it dies without a word, in characters. */
const SAID = 4000

/**
 * Host — one Python process, and questions to it that are answered a piece at
 * a time.
 *
 * It holds one model for as long as it lives. When it dies every question
 * still open fails with the last it printed, and so does every later one.
 */
export function Host(opts: { command: string[]; cwd: string; env: Record<string, string>; name: string }) {
    let next = 1
    let broken: AxonError | null = null
    let said = ""
    const open = new Map<number, (line: Line | null) => void>()

    const child = Bun.spawn(opts.command, { cwd: opts.cwd, env: opts.env, windowsHide: true, stdin: "pipe", stdout: "pipe", stderr: "pipe" })
    // The daemon is the only reason it exists: it must not hold the daemon open.
    child.unref()

    function fail(why: string): void {
        broken ??= err("MODEL_RUN_FAILED", { detail: `${opts.name}: ${why}` })
        for (const tell of [...open.values()]) tell(null)
    }
    // Read to its end before its exit is told, so that the reason it gave is in hand.
    const heard = (async () => {
        const reader = new TextDecoder()
        for await (const chunk of child.stderr) said = `${said}${reader.decode(chunk, { stream: true })}`.slice(-SAID)
    })()
    void Promise.all([child.exited, heard]).then(([code]) => fail(`its process ${child.signalCode ? `was stopped by ${child.signalCode}` : `ended with code ${code}`}${last(said)}`))
    createInterface({ input: Readable.fromWeb(child.stdout as never) }).on("line", text => {
        let line: Line
        try { line = JSON.parse(text) as Line } catch { child.kill(); return fail(`it said something that is not an answer: ${text.slice(0, 200)}`) }
        open.get(line.id)?.(line)
    })

    function send(message: object): void {
        child.stdin.write(`${JSON.stringify(message)}\n`)
        void child.stdin.flush()
    }

    return {
        /** Ask, and have each piece as it comes. When `signal` goes it is told to stop, and ends when it has. */
        async *ask(ask: { op: string } & Record<string, unknown>, signal?: AbortSignal): AsyncGenerator<unknown> {
            if (broken) throw broken
            const id = next++
            const waiting: (Line | null)[] = []
            let wake: (() => void) | null = null
            open.set(id, line => { waiting.push(line); wake?.() })
            const stop = (): void => { if (!broken) send({ op: "stop", id: id }) }
            signal?.addEventListener("abort", stop, { once: true })
            let over = false
            try {
                send({ ...ask, id: id })
                for (;;) {
                    while (waiting.length === 0) await new Promise<void>(resolve => { wake = resolve })
                    const line = waiting.shift()!
                    if (line === null || "fault" in line || "end" in line) over = true
                    if (line === null) throw broken!
                    if ("end" in line) { signal?.throwIfAborted(); return }
                    if ("fault" in line) { signal?.throwIfAborted(); throw err(FAULTS[line.fault.kind as keyof typeof FAULTS] ?? "MODEL_RUN_FAILED", { detail: line.fault.message }) }
                    yield line.value
                }
            } finally {
                signal?.removeEventListener("abort", stop)
                // Left part way: it is still at it, and the next question would wait behind this one.
                if (!over) stop()
                open.delete(id)
            }
        },

        /** End it, and wait until it has gone and what it held is free. */
        async close(): Promise<void> {
            fail("it was unloaded")
            child.kill("SIGKILL")
            await child.exited
        },
    }
}

export type HostT = ReturnType<typeof Host>

/** What it printed last, which is nearly always why. */
function last(said: string): string {
    const lines = said.trim().split("\n").filter(line => line.trim())
    return lines.length ? `: ${lines.slice(-3).join(" ")}` : ""
}
