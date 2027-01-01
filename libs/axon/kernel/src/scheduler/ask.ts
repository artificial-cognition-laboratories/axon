import { err } from "@arcforge/err"
import { addressedTo, type AxonEntry, type AxonEventMap, type AxonStimulusEntry, type AxonStimulusInput } from "@arcforge/types"
import type { AxonSessionT } from "@arcforge/session"
import type { KernelBus } from "../contracts"
import { Channel } from "./channel"
import { isEntry } from "./entry"

type AskInput = {
    content?: string | string[]
    stimuli?: AxonStimulusInput[]
    /** The surface the message arrived on — the address the mind answers to. */
    channel?: string
}

/**
 * Ask — a request, made of a mind that has no requests.
 *
 * A continuous mind runs on its own clock and hears whatever it is sent, so
 * nothing about it begins or ends with a message. A caller that wants an
 * answer — `axon -p`, an API, another agent — still gets one: the message is
 * admitted, the entries the mind commits for this caller's channel (or for
 * no one) stream back as they land, and the stream ends when the mind has
 * SETTLED the message — every system that reads stimuli has taken it, and
 * every run that took it, and whatever that run started, has ended. The mind
 * says so itself (`cognet:settled`), by the seq it received each stimulus at.
 * One it settled by failing ends the stream by throwing what went wrong.
 *
 * Nothing is reserved, and nothing is locked: the mind keeps ticking, other
 * clients keep talking, and a caller that walks away leaves nothing held.
 */
export function Ask(opts: { session: AxonSessionT; bus: KernelBus; /** Whether the mind takes it: one it doesn't is never settled, and not waited on. */ takes: (entry: AxonStimulusEntry) => boolean; interrupt: (reason: "user") => void }) {
    /** Callers waiting on a stimulus, by the seq the mind received it at. */
    const waiting = new Map<number, (failed: boolean) => void>()

    return {
        /** The mind is done with these stimuli. */
        settled({ seqs, failed }: AxonEventMap["cognet:settled"]): void {
            for (const seq of seqs) {
                waiting.get(seq)?.(failed === true)
                waiting.delete(seq)
            }
        },

        stream(input: AskInput) {
            const channel = input.channel ?? "terminal"
            const asked: number[] = []

            const wire = (async function* () {
                const out = Channel<AxonEntry>()
                // What went wrong last, for a message the mind gives up on: it says that it did, and the record says why.
                let wrong: unknown = null
                const unsubscribe = opts.bus.onAny((_type, payload) => {
                    if (isError(payload)) wrong = payload.data.error
                    if (!isEntry(payload)) return
                    if (!addressedTo(payload.data, channel)) return
                    out.push(payload)
                })
                try {
                    // Each waited on the moment it is admitted: the mind may settle the first while a later one is still going in.
                    const settling: Array<Promise<boolean>> = []
                    const admitted = (seq: number) => {
                        asked.push(seq)
                        settling.push(new Promise<boolean>(resolve => waiting.set(seq, resolve)))
                    }
                    const contents = input.content === undefined ? [] : Array.isArray(input.content) ? input.content : [input.content]
                    for (const content of contents) admitted((await opts.session.stimuli.ingest("cognet:stimulus:text", { channel: channel, content: content })).time.seq)
                    for (const stimulus of input.stimuli ?? []) {
                        const entry = await opts.session.stimuli.ingest(stimulus.type, stimulus.data as never) as AxonStimulusEntry
                        if (opts.takes(entry)) admitted(entry.time.seq)
                    }
                    void Promise.all(settling).then(failed => failed.includes(true) ? out.fail(wrong ?? err("MODEL_TURN_FAILED", { detail: "the mind gave up on the message without saying why" })) : out.close())
                    yield* out
                } finally {
                    unsubscribe()
                    for (const seq of asked) waiting.delete(seq)
                }
            })()

            return { stream: wire, interrupt: () => opts.interrupt("user") }
        },
    }
}

function isError(payload: unknown): payload is { data: AxonEventMap["axon:error"] } {
    return typeof payload === "object" && payload !== null && "type" in payload && payload.type === "axon:error"
}

export type AskT = ReturnType<typeof Ask>
