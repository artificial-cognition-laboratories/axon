import { err } from "@arcforge/err"
import type { ConverseHappened } from "@arcforge/types"

/**
 * How long a reply being written is gathered before it is handed over. A model
 * writes some tens of pieces a second and every hand-over is a recorded call;
 * this is short enough to read as writing and long enough to be several pieces.
 */
const GATHER_MS = 60

/** Kinds that are pieces of something longer: gathered, and joined to the piece before. */
const PIECES: ReadonlySet<ConverseHappened["kind"]> = new Set(["text", "thinking"])

/**
 * Heard — what has happened in one conversation and has yet to be heard.
 *
 * Everything is numbered, and kept until it is asked past: an answer can be
 * lost between here and the mind (its run was cancelled as it was sent), and
 * a reply with a hole in it is worse than one told twice.
 */
export function Heard() {
    let kept: Array<{ at: number; happened: ConverseHappened }> = []
    let last = 0
    /** The newest already handed over once: it is fixed, so nothing more is joined to it. */
    let given = 0
    let asker: { wake(): void } | null = null
    let gathering: ReturnType<typeof setTimeout> | null = null

    function wake(): void {
        if (gathering) clearTimeout(gathering)
        gathering = null
        asker?.wake()
    }

    function take(): { heard: number; happened: ConverseHappened[] } {
        given = last
        return { heard: last, happened: kept.map(one => one.happened) }
    }

    return {
        add(happened: ConverseHappened): void {
            const before = kept.at(-1)
            const joins = before !== undefined && before.at > given && PIECES.has(happened.kind)
                && before.happened.kind === happened.kind && before.happened.within === happened.within
            if (joins) before.happened = { ...before.happened, text: `${before.happened.text ?? ""}${happened.text ?? ""}` }
            else kept.push({ at: ++last, happened: happened })
            if (!asker) return
            if (!PIECES.has(happened.kind)) wake()
            else gathering ??= setTimeout(wake, GATHER_MS)
        },

        /** Everything after `heard`, once there is something. */
        async next(heard: number, signal?: AbortSignal): Promise<{ heard: number; happened: ConverseHappened[] }> {
            if (!Number.isInteger(heard) || heard < 0 || heard > last) throw err("SERVICE_INVALID", { detail: `next was asked past ${heard}, and only ${last} things have happened`, context: { heard: heard, last: last } })
            signal?.throwIfAborted()
            if (asker) throw err("SERVICE_INVALID", { detail: "this conversation is already being listened to" })
            kept = kept.filter(one => one.at > heard)
            if (kept.length > 0) return take()
            await new Promise<void>((resolve, reject) => {
                const stop = () => {
                    asker = null
                    reject(new DOMException("no longer listening", "AbortError"))
                }
                asker = {
                    wake() {
                        asker = null
                        signal?.removeEventListener("abort", stop)
                        resolve()
                    },
                }
                signal?.addEventListener("abort", stop, { once: true })
            })
            return take()
        },
    }
}

export type HeardT = ReturnType<typeof Heard>
