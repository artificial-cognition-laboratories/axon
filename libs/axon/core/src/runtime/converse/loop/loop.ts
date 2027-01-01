import { PLAIN_CONTRACT, PlainReader, type PlainPiece } from "@arcforge/air"
import type { AxonConverseDriver, AxonEngineDriver, AxonEngineMessage, AxonEngineResponse, ConverseAnswer, ConverseHost, ConversePast, ConverseSink } from "@arcforge/types"
import { carriedFault, steady } from "@arcforge/engines"
import { rendered, type Called } from "./render"
import { asked, refusal, RUN } from "./tool"
import { asking, cut, full, weight } from "./shorten"

type LoopOpts = {
    /** A model that is sent everything and writes the next reply. */
    engine: AxonEngineDriver
    /** Tokens it can hold, when known. */
    window?: number
    sees: boolean
}

/** Tries at one request before its failure is the turn's. */
const TRIES = 3
const RETRY_MS = 1_000
/** The longest a provider that asks us to wait is waited for. */
const PATIENCE_MS = 30_000

/** How long a stopped turn is waited for. */
const CLOSING_MS = 1_000

/** Requests in one turn. Nothing a person asks for takes this many; a model going in circles does. */
const STEPS = 200

/** Said to a model whose reply had nothing in it: usually it asked for code in a form that was thrown away on its way here. */
const NUDGE: AxonEngineMessage = { role: "user", content: "[Your last reply arrived empty. Write your answer, or ask for code to be run in the way your instructions describe.]" }

/** A turn in progress. */
type Turn = { stop: AbortController; usage: { input: number; output: number }; answers: Map<string, (answer: ConverseAnswer) => void> }

/** One reply, read: what it asked to have run, if anything. */
type Reply = { runs: Run[]; wrote: boolean; response: AxonEngineResponse }

/** Code to run, under the name its answer will have — or why what was asked for cannot be. */
type Run = { step: string; code: string }

/**
 * Loop — a conversation held here, with a model that holds none.
 *
 * The other half of a program like Claude's: it asks for a reply, has the code
 * in it run, shows the model what came of it, and goes on until a reply asks
 * for nothing. The conversation itself is the machine's transcript, read
 * again before each request, so there is no second copy here to disagree with
 * it. What is said mid-turn is in it by the next request.
 *
 * A model asks for code by calling for it, where its driver carries calls:
 * most are trained to, and some cannot be talked out of it. Elsewhere it
 * writes a tag.
 */
export function Loop(opts: LoopOpts): AxonConverseDriver {
    return {
        kind: "converse",
        steers: true,
        sees: opts.sees,
        keeps: null,

        async open(brief, host, tell) {
            const calls = opts.engine.calls === true
            /** Replies that made calls, by the step each became: what their provider needs to see again. Not kept past this process, after which they are told as what was done. */
            const called = new Map<string, Called>()
            const system: AxonEngineMessage = { role: "system", content: brief.runs && !calls ? `${PLAIN_CONTRACT}\n\n${brief.instructions}` : brief.instructions }
            let turn: Turn | null = null
            let going: Promise<void> = Promise.resolve()
            /** Whether something was said that no request has carried yet. */
            let fresh = false
            /** Tokens the last request and its reply came to, as the provider counted them. */
            let held = 0

            async function go(mine: Turn): Promise<void> {
                try {
                    await work(mine)
                    end(mine, { kind: "ended", why: "done" })
                } catch (cause) {
                    end(mine, mine.stop.signal.aborted
                        ? { kind: "ended", why: "interrupted" }
                        : { kind: "ended", why: "failed", text: cause instanceof Error ? cause.message : String(cause), ...(carriedFault(cause) ? { fault: carriedFault(cause)! } : {}) })
                }
            }

            function end(mine: Turn, ended: Parameters<ConverseSink>[0]): void {
                turn = null
                const { input, output } = mine.usage
                if (input + output > 0) tell({ kind: "usage", usage: { input: input, output: output, held: held, ...(opts.window !== undefined ? { window: opts.window } : {}) } })
                tell(ended)
            }

            async function work(mine: Turn): Promise<void> {
                for (let step = 0; step < STEPS; step++) {
                    await shortened(mine)
                    fresh = false
                    const { runs, wrote, response } = await reply(mine)
                    mine.stop.signal.throwIfAborted()
                    if (runs.length > 0) for (const run of runs) await ran(mine, run)
                    else if (response.stopReason === "length") throw new Error("The reply was cut off at the most this model writes at once.")
                    else if (!wrote) throw new Error("The model answered with nothing.")
                    else if (!fresh) return
                }
                throw new Error(`Stopped after ${STEPS} steps without finishing.`)
            }

            function messages(entries: Parameters<typeof rendered>[0]): AxonEngineMessage[] {
                return [system, ...rendered(entries, { sees: opts.sees, called: called, runs: calls ? "call" : "tag" })]
            }

            /** What a reply asks for by calling, remembered as its provider needs it. */
            function calling(response: AxonEngineResponse): Run[] {
                if (!response.calls?.length) return []
                const made = response.calls.map(call => ({ ...call, step: crypto.randomUUID() }))
                const reply: Called = { replay: response.replay, calls: made }
                for (const call of made) called.set(call.step, reply)
                return made.map(call => ({ step: call.step, code: asked(call) }))
            }

            /** One reply, told as it is written. A failure is tried again only while none of it has been told. */
            async function reply(mine: Turn): Promise<Reply> {
                let silent = false
                for (let tried = 1; ; tried++) {
                    const reader = PlainReader({ runs: brief.runs === true && !calls })
                    const runs: Run[] = []
                    let wrote = false
                    const take = (pieces: PlainPiece[]): void => {
                        for (const piece of pieces) {
                            if (piece.kind === "run") {
                                // Half a program is not run: what it would do is not what was meant.
                                runs.push({ step: crypto.randomUUID(), code: piece.whole ? piece.text : refusal("the reply ended before </run>") })
                                continue
                            }
                            // Reasoning alone can be begun again: it is nobody's answer.
                            if (piece.kind === "text" && piece.text.trim() !== "") wrote = true
                            tell({ kind: piece.kind, text: piece.text })
                        }
                    }
                    try {
                        const response = await requested(mine, [...messages(brief.past.entries()), ...(silent ? [NUDGE] : [])], event => {
                            if (event.type === "text:delta") take(reader.feed(event.content))
                            else take([{ kind: "thinking", text: event.content }])
                        })
                        take(reader.end())
                        runs.push(...calling(response))
                        return { runs: runs, wrote: wrote, response: response }
                    } catch (cause) {
                        silent = carriedFault(cause)?.code === "EMPTY_RESPONSE"
                        const wait = again(cause)
                        if (wrote || wait === null || tried === TRIES || mine.stop.signal.aborted) throw cause
                        await paused(wait * tried, mine.stop.signal)
                    }
                }
            }

            /** One request, counted. */
            async function requested(mine: Turn, messages: AxonEngineMessage[], hear: (event: { type: "text:delta" | "thinking:delta"; content: string }) => void): Promise<AxonEngineResponse> {
                const effort = host.effort()
                for await (const event of steady(opts.engine, { messages: messages, ...(calls && brief.runs ? { tools: [RUN] } : {}), signal: mine.stop.signal, ...(effort !== null ? { effort: effort } : {}) })) {
                    if (event.type !== "done") {
                        hear(event)
                        continue
                    }
                    const { tokens } = event.response.meta
                    if (tokens) {
                        mine.usage.input += tokens.in
                        mine.usage.output += tokens.out
                        held = tokens.in + tokens.out
                    }
                    if (event.response.stopReason === "abort") mine.stop.signal.throwIfAborted()
                    return event.response
                }
                throw new Error("The model stopped without saying it was done.")
            }

            /** Have the code run by the agent. What came of it is in the transcript by the time this returns. */
            async function ran(mine: Turn, { step, code }: Run): Promise<void> {
                const { signal } = mine.stop
                const answered = new Promise<void>((resolve, reject) => {
                    mine.answers.set(step, () => resolve())
                    signal.addEventListener("abort", () => reject(signal.reason), { once: true })
                })
                tell({ kind: "run", step: step, text: code })
                await answered
            }

            /** Sum up what is old, once there is more than the model can comfortably hold. */
            async function shortened(mine: Turn): Promise<void> {
                const entries = brief.past.entries()
                if (!full(Math.max(held, weight(entries)), opts.window)) return
                const at = cut(entries, opts.window)
                if (at === 0) return
                const before = Math.max(held, weight(entries))
                tell({ kind: "compacting" })
                let text = ""
                await requested(mine, asking(messages(entries.slice(0, at))), event => { if (event.type === "text:delta") text += event.content })
                if (text.trim() === "") throw new Error("This conversation is too long for the model, and it could not sum it up.")
                // Counted now: more may have been said while it was being written.
                tell({ kind: "summary", text: text.trim(), kept: brief.past.entries().length - at })
                tell({ kind: "compacted", before: before, after: weight(brief.past.entries()) })
                held = 0
            }

            return {
                id: crypto.randomUUID(),
                resumed: brief.past.entries().length > 0,

                async say(said) {
                    fresh = true
                    tell({ kind: "said", ...(said.ref !== undefined ? { ref: said.ref } : {}) })
                    if (turn) return
                    turn = { stop: new AbortController(), usage: { input: 0, output: 0 }, answers: new Map() }
                    going = go(turn)
                },

                async answer(answer) {
                    const waiting = turn?.answers.get(answer.step)
                    if (!waiting) throw new Error(`nothing is waiting for an answer to ${answer.step}`)
                    turn!.answers.delete(answer.step)
                    waiting(answer)
                },

                async interrupt() { turn?.stop.abort() },
                // All it waits on is code it runs in the agent, which its next request needs the answer to.
                background: async () => false,
                async close() {
                    turn?.stop.abort()
                    // Its end belongs in the record; a provider that will not let go does not hold everything up.
                    await Promise.race([going, new Promise(resolve => setTimeout(resolve, CLOSING_MS))])
                },
            }
        },
    }
}

/** How long to wait before trying again, or null when trying again would change nothing. */
function again(cause: unknown): number | null {
    const fault = carriedFault(cause)
    if (!fault?.retryable) return null
    return Math.min(fault.retryAfterMs ?? RETRY_MS, PATIENCE_MS)
}

function paused(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, ms)
        signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason) }, { once: true })
    })
}
