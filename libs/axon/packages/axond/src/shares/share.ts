import type { AxonEventMap } from "@arcforge/types"
import type { CaptureOpts, CaptureT } from "./capture"
import { sizeOf } from "./jpegs"

/** How long until a picture the agent was not there for is offered again, ms. */
const AGAIN_MS = 500

export type Size = { width: number; height: number }

type ShareOpts = {
    channel: string
    capture(opts: CaptureOpts): CaptureT
    /** Put one picture before the agent. False while it is starting, or starting again. */
    send(picture: { channel: string; mime: string; data: string; sensed: number }): Promise<boolean>
    /** Write in the agent's log what it was lent, and that it was taken back. */
    record<K extends "axon:sense:lent" | "axon:sense:returned">(type: K, data: AxonEventMap[K]): Promise<void>
    changed(): void
    /** It is over. `cause` when that is a fault. */
    ended(cause?: unknown): void
}

/**
 * Share — one screen or window lent to one agent, from the picker until it is taken back.
 * An agent slower than the screen is shown the newest picture, and never a queue of old ones.
 */
export function Share(opts: ShareOpts) {
    let size: Size | null = null
    let newest: { data: Buffer; sensed: number } | null = null
    let sending = false
    let over = false
    const capture = opts.capture({
        saw(picture) {
            newest = { data: picture, sensed: Date.now() }
            if (!sending) void pump()
        },
        ended: (why, cause) => end(why === "cancelled" ? "nothing was picked" : "what was shared is gone", cause),
    })

    async function pump(): Promise<void> {
        sending = true
        try {
            while (newest && !over) {
                const picture = newest
                newest = null
                const taken = await opts.send({ channel: opts.channel, mime: "image/jpeg", data: picture.data.toString("base64"), sensed: picture.sensed })
                if (over) return
                if (!taken) {
                    newest ??= picture
                    await Bun.sleep(AGAIN_MS)
                } else if (!size) {
                    size = sizeOf(picture.data)
                    await opts.record("axon:sense:lent", { channel: opts.channel, kind: "screen", ...size })
                    opts.changed()
                }
            }
        } catch (cause) {
            end("it could not be shown to the agent", cause)
        } finally {
            sending = false
        }
    }

    /** `why` as the agent's log is to have it, or null when there is no agent left to write it. */
    function end(why: string | null, cause?: unknown): void {
        if (over) return
        over = true
        newest = null
        capture.stop()
        // One the agent never saw anything of was never lent.
        const told = size && why !== null ? opts.record("axon:sense:returned", { channel: opts.channel, why: why }) : Promise.resolve()
        told.then(() => opts.ended(cause), failed => opts.ended(cause ?? failed))
    }

    return {
        channel: opts.channel,
        /** How large it is, once the agent has seen it. Null while it is being picked. */
        get size(): Size | null { return size },
        stop: (): void => end("it was taken back"),
        /** The agent it was lent to is gone. */
        drop: (): void => end(null),
    }
}

export type ShareT = ReturnType<typeof Share>
