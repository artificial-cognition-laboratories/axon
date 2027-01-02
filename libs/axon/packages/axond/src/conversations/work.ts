import { errorMap } from "@arcforge/err"
import type { Talking } from "@arcforge/platform/build/runtime"
import type { Said } from "./talk"
import type { Unfinished, UnfinishedT } from "./unfinished"

/** How an agent is let go of, as far as what it was doing goes: for good, left alone with nothing to do, or with the daemon. */
export type Left = "stopped" | "idle" | "cut"

type WorkOpts = {
    agent: string
    session: string
    workspace?: string
    store: Pick<UnfinishedT, "of" | "keep" | "forget">
    /** It takes turns: one asked at a time, or a mind on a clock that says when it is done. Null until the mind has said. */
    turns: boolean | null
}

type Event = { time?: { seq: number }; context?: { origin?: number }; data?: { channel?: string; content?: unknown; seqs?: number[]; systems?: { holds?: boolean }[]; error?: { code?: string; context?: { resetsAt?: unknown } } } }

/**
 * Work — what one agent is in the middle of, kept on disk for as long as it is. A mind that never
 * finishes anything has nothing to go back to, and is not followed.
 */
export function Work(opts: WorkOpts) {
    let turns = opts.turns
    let busy = false
    let limit: { at: number; until: number | null } | null = null
    /** This stretch of work is one that was broken off before, and taken up by itself. */
    let carried = false
    const unread = new Map<number, string>()
    /** As it was last written, but for when. */
    let written: string | null = null
    /** Left by the agent before this one. */
    let before = opts.store.of(opts.session)
    let over = false

    function keep(part: Pick<Unfinished, "why" | "until" | "ask"> & { at: number }, queued: Said[]): void {
        const work: Unfinished = { agent: opts.agent, session: opts.session, ...(opts.workspace === undefined ? {} : { workspace: opts.workspace }), ...part, unread: [...unread.values()], queued: queued }
        const now = JSON.stringify({ ...work, at: 0 })
        if (now === written) return
        opts.store.keep(work)
        written = now
    }

    function beat(): void {
        const now = busy && turns === true ? opts.store.of(opts.session) : null
        if (now) opts.store.keep({ ...now, at: Date.now() })
    }

    return {
        /** What was left unfinished here and has not been taken up. Taking it is up to whoever asks. */
        get before(): Unfinished | null { return before },

        /** What was left is being taken up. `alone`: by itself, and not because somebody said so. */
        take(alone: boolean): void {
            before = null
            carried = alone
        },

        heard(type: string, event: unknown): void {
            const { time, context, data } = event as Event
            if (type === "cognet:schedule:declare") turns = opts.turns ?? data?.systems?.some(system => system.holds) ?? false
            else if (type === "cognet:stimulus:text" && !data?.channel?.startsWith("/")) {
                limit = null
                // Where a turn is asked for, asking is being read.
                if (opts.turns === null && time) unread.set(context?.origin ?? time.seq, [data?.content].flat().join("\n"))
            } else if (type === "cognet:taken" || type === "cognet:settled") for (const seq of data?.seqs ?? []) unread.delete(seq)
            else if (type === "axon:error" && data?.error?.code === errorMap.ENGINE_ALLOWANCE_SPENT.code) {
                const until = data.error.context?.resetsAt
                limit = { at: Date.now(), until: typeof until === "number" ? until : null }
            }
        },

        /** Where it stands is different now, or was looked at. */
        stands(talk: Talking, queued: Said[]): void {
            if (over || turns !== true) return
            const was = busy
            busy = talk.busy
            if (busy) {
                // At something again: the limit it ran into before is behind it.
                if (!was) limit = null
                // Broken off once more, it may be what it does that brings the daemon down.
                return keep({ why: "cut", at: Date.now(), until: null, ask: carried }, queued)
            }
            if (!was) return
            carried = false
            if (limit && !talk.interrupted) return keep({ why: "limit", ...limit, ask: limit.until === null || limit.until <= limit.at }, queued)
            written = null
            opts.store.forget(opts.session)
        },

        /** It is still at it: when it was last is how long ago a daemon that died did. */
        beat: beat,

        /** The agent goes. */
        end(how: Left): void {
            if (how === "cut") beat()
            over = true
            if (how === "cut") return
            // Left alone until its limit resets, it is started again for that.
            if (how === "idle" && opts.store.of(opts.session)?.why === "limit") return
            opts.store.forget(opts.session)
        },
    }
}

export type WorkT = ReturnType<typeof Work>
