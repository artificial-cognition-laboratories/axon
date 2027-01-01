import type { AxonConverseDriver, ConverseAnswer, ConverseHappened, ConverseSaid } from "@arcforge/types"

/** A turn in progress: what was added to it, who waits for an answer, and how it is stopped. */
type Turn = { added: string[]; answers: Map<string, (answer: ConverseAnswer) => void>; stop: AbortController; /** Lets what it is waiting on go on beside it. */ release: (() => void) | null }

/** What each step of a turn may do. */
type Talk = {
    tell(happened: ConverseHappened): void
    /** Take a step of its own, if the machine allows it. */
    step(tool: string, input: Record<string, unknown>, does: { activity: string; data: Record<string, unknown> }): Promise<string>
    run(code: string): Promise<string>
    wait(ms: number): Promise<void>
    /** Wait on a command — until it is done, or let go on beside the turn. */
    sleep(ms: number): Promise<string>
    added: string[]
}

/** How long one piece of a scripted reply takes. */
const PIECE_MS = 5

/**
 * What the stand-in does when told to, one line at a time. Anything else is
 * said back. Enough to drive every kind of thing that can happen in a
 * conversation, at no cost and with no model.
 */
const COMMANDS: ReadonlyArray<{ is: RegExp; does(talk: Talk, rest: string): Promise<string> }> = [
    { is: /^bash (.*)$/s, does: (talk, rest) => talk.step("Bash", { command: rest }, { activity: "proc:exec", data: { command: rest } }) },
    { is: /^edit (.*)$/s, does: (talk, rest) => talk.step("Edit", { file_path: rest, old_string: "a", new_string: "b" }, { activity: "file:patch", data: { path: rest, before: "a", after: "b" } }) },
    { is: /^run (.*)$/s, does: (talk, rest) => talk.run(rest) },
    { is: /^wait (\d+)$/, does: async (talk, rest) => { await talk.wait(Number(rest)); return "waited" } },
    { is: /^sleep (\d+)$/, does: (talk, rest) => talk.sleep(Number(rest)) },
    { is: /^fail (.*)$/s, does: async (_talk, rest) => { throw new Error(rest) } },
]

/**
 * MockConverse — a model that keeps its own conversation, with no model in it.
 *
 * It behaves as the real ones do where that can catch a mind out: replies
 * come in pieces, a step is asked about before it is taken, code is answered
 * by whoever runs it, what is said mid-turn joins the turn, and a turn that
 * is stopped ends interrupted. A command let go on beside its turn brings a
 * turn of its own when it is done, which nobody asked for.
 */
export function MockConverse(): AxonConverseDriver {
    /** Every conversation there has been, by id: what `resume` goes on with. */
    const past = new Map<string, string[]>()

    return {
        kind: "converse",
        steers: true,
        sees: true,
        keeps: "mock-converse",
        async open(brief, host, tell) {
            const resumed = brief.resume !== undefined && past.has(brief.resume)
            const id = resumed && brief.before === undefined ? brief.resume! : crypto.randomUUID()
            const history = resumed ? [...past.get(brief.resume!)!] : []
            if (resumed && brief.before !== undefined) history.length = Number(brief.before)
            // Said to another model since: it is told, as the real ones are.
            for (const entry of brief.past.missed) if (entry.kind === "said" || entry.kind === "summary") history.push(entry.text)
            past.set(id, history)
            let turn: Turn | null = null
            /** Commands going on beside the conversation. */
            const beside = new Set<ReturnType<typeof setTimeout>>()

            function leave(ms: number): void {
                const timer = setTimeout(() => {
                    beside.delete(timer)
                    tell({ kind: "background", running: beside.size })
                    if (turn) return
                    tell({ kind: "began", text: "a command finished" })
                    void go({ text: "the command finished" })
                }, ms)
                beside.add(timer)
                tell({ kind: "background", running: beside.size })
            }

            async function go(said: ConverseSaid): Promise<void> {
                const mine: Turn = { added: [], answers: new Map(), stop: new AbortController(), release: null }
                turn = mine
                const talk: Talk = {
                    tell: tell,
                    added: mine.added,
                    wait: ms => new Promise((resolve, reject) => {
                        const timer = setTimeout(resolve, ms)
                        mine.stop.signal.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("stopped")) }, { once: true })
                    }),
                    async step(tool, input, does) {
                        const step = crypto.randomUUID()
                        tell({ kind: "step", step: step, tool: tool, activity: does.activity, data: JSON.stringify(does.data) })
                        const verdict = host.tools ? await host.allow({ id: step, tool: tool, input: input }, mine.stop.signal) : { allow: false as const, reason: "no tools here" }
                        tell({ kind: "result", step: step, ok: verdict.allow, text: verdict.allow ? `${tool} done` : verdict.reason })
                        return verdict.allow ? `${tool} done` : `refused: ${verdict.reason}`
                    },
                    async sleep(ms) {
                        const step = crypto.randomUUID()
                        const began = Date.now()
                        tell({ kind: "step", step: step, tool: "Bash", activity: "proc:exec", data: JSON.stringify({ command: `sleep ${ms}` }) })
                        const released = new Promise<boolean>(resolve => { mine.release = () => resolve(true) })
                        const left = await Promise.race([released, talk.wait(ms).then(() => false)])
                        mine.release = null
                        if (left) leave(Math.max(0, ms - (Date.now() - began)))
                        tell({ kind: "result", step: step, ok: true, text: left ? "in the background" : "slept" })
                        return left ? "it goes on" : "slept"
                    },
                    async run(code) {
                        if (!brief.runs) return "it may not run code"
                        const step = crypto.randomUUID()
                        const answered = new Promise<ConverseAnswer>((resolve, reject) => {
                            mine.answers.set(step, resolve)
                            mine.stop.signal.addEventListener("abort", () => reject(new Error("stopped")), { once: true })
                        })
                        tell({ kind: "run", step: step, text: code })
                        const answer = await answered
                        return `${answer.ok ? "ok" : "failed"}: ${answer.text}`
                    },
                }
                try {
                    for (const line of said.text.split("\n").filter(one => one !== "")) await speak(talk, await act(talk, line))
                    // What was said while it worked is answered in the same turn.
                    while (mine.added.length > 0) await speak(talk, `and ${mine.added.shift()}`)
                    tell({ kind: "usage", usage: { input: 10 * history.length, output: 5, held: 10 * history.length, window: 1_000 } })
                    end({ kind: "ended", why: "done" })
                } catch (cause) {
                    end(mine.stop.signal.aborted ? { kind: "ended", why: "interrupted" } : { kind: "ended", why: "failed", text: cause instanceof Error ? cause.message : String(cause) })
                }
            }

            function end(happened: ConverseHappened): void {
                turn = null
                tell(happened)
            }

            return {
                id: id,
                resumed: resumed,
                async say(said) {
                    tell({ kind: "said", mark: String(history.length), ...(said.ref !== undefined ? { ref: said.ref } : {}) })
                    const seen = (said.pictures ?? []).map(({ mime, data }) => `saw ${mime} of ${Buffer.from(data, "base64").byteLength}`)
                    const whole = [...seen, said.text].filter(part => part !== "").join("\n")
                    history.push(whole)
                    if (turn) turn.added.push(whole)
                    else void go({ ...said, text: whole })
                },
                async answer(answer) {
                    turn?.answers.get(answer.step)?.(answer)
                },
                async interrupt() { turn?.stop.abort() },
                async background() {
                    if (!turn?.release) return false
                    turn.release()
                    return true
                },
                async close() {
                    turn?.stop.abort()
                    for (const timer of beside) clearTimeout(timer)
                    if (beside.size > 0) tell({ kind: "background", running: 0 })
                    beside.clear()
                },
            }

            async function act(talk: Talk, line: string): Promise<string> {
                if (line === "history") return history.slice(0, -1).join(" | ") || "nothing"
                if (line === "who") return brief.instructions
                for (const command of COMMANDS) {
                    const found = line.match(command.is)
                    if (found) return command.does(talk, found[1]!)
                }
                return `you said ${line}`
            }
        },
    }
}

async function speak(talk: Talk, text: string): Promise<void> {
    for (const [at, word] of text.split(" ").entries()) {
        talk.tell({ kind: "text", text: at === 0 ? word : ` ${word}` })
        await talk.wait(PIECE_MS)
    }
    talk.tell({ kind: "text", text: "\n" })
}
