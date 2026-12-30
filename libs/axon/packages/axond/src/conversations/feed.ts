import type { Frame } from "./frames"

/** How much of an agent someone follows: everything, or only where things stand. */
export type Following = "all" | "standing"

/** Events one follower may be behind by before it is let go, to come back and catch up. */
const BEHIND = 50_000
/** Said when nothing else is, so a follower that vanished without a word is noticed. */
const BEAT_MS = 15_000

/** Feed — one agent, told to everyone who has it open. */
export function Feed() {
    const followers = new Set<ReturnType<typeof Follower>>()
    let beating: ReturnType<typeof setInterval> | null = null

    function rest(): void {
        if (followers.size > 0 || !beating) return
        clearInterval(beating)
        beating = null
    }

    return {
        /** Follow it. Nothing is told until `open`, but how a boot is going. */
        follow(following: Following, signal: AbortSignal | undefined, left: () => void) {
            const follower = Follower({ following: following, left: () => { followers.delete(follower); rest(); left() } })
            followers.add(follower)
            if (signal?.aborted) follower.end()
            signal?.addEventListener("abort", follower.end, { once: true })
            beating ??= setInterval(() => { for (const one of followers) one.beat() }, BEAT_MS)
            beating.unref?.()
            return follower
        },

        tell(frame: Frame): void {
            for (const follower of followers) follower.tell(frame)
        },

        /** End it for everyone. `closed` when the agent stopped, rather than the daemon under it. */
        end(closed: boolean): void {
            for (const follower of [...followers]) {
                if (closed) follower.put({ kind: "closed" })
                follower.end()
            }
        },
    }
}

export type FeedT = ReturnType<typeof Feed>

/** One reader of a feed. What it has not read yet waits here, events together. */
function Follower(opts: { following: Following; left: () => void }) {
    let waiting: Frame[] = []
    /** Events waiting here, and how many may: what it joined with is not it falling behind. */
    let behind = 0
    let most = BEHIND
    let open = false
    let ended = false
    let wake: (() => void) | null = null

    function put(frame: Frame): void {
        if (ended) return
        const tail = waiting.at(-1)
        if (frame.kind === "events") {
            behind += frame.events.length
            if (tail?.kind === "events") tail.events.push(...frame.events)
            else waiting.push({ kind: "events", events: [...frame.events] })
        } else if (frame.kind === "standing" && tail?.kind === "standing") waiting[waiting.length - 1] = frame
        else waiting.push(frame)
        wake?.()
    }

    function end(): void {
        if (ended) return
        ended = true
        opts.left()
        wake?.()
    }

    return {
        put: put,
        end: end,
        /** From here on it is told everything. Called with what has been so far already put. */
        open(): void {
            open = true
            most = behind + BEHIND
        },

        tell(frame: Frame): void {
            if (!open && frame.kind !== "progress" && frame.kind !== "timing") return
            if (opts.following === "standing" && (frame.kind === "events" || frame.kind === "printed" || frame.kind === "blueprint")) return
            put(frame)
            if (open && behind > most) { waiting = []; end() }
        },

        beat(): void { if (waiting.length === 0) put({ kind: "beat" }) },

        /** Everything put here, until it ends. */
        async *read(): AsyncGenerator<Frame> {
            try {
                while (true) {
                    const frame = waiting.shift()
                    if (frame) {
                        if (frame.kind === "events") behind -= frame.events.length
                        yield frame
                    } else if (ended) return
                    else await new Promise<void>(resolve => { wake = resolve })
                }
            } finally {
                end()
            }
        },
    }
}
