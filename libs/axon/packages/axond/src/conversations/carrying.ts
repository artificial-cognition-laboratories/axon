import { CARRIED } from "@arcforge/types"
import type { ConversationsT } from "./conversations"
import type { Unfinished, UnfinishedT } from "./unfinished"

/** How long after the daemon went an agent still goes on by itself. Later than that, the person has moved on, or the files have. */
const OUTAGE_MS = 60 * 60_000
/** The furthest off a reset may be for an agent to go on at it by itself. */
const RESET_MS = 24 * 60 * 60_000
/** After the reset: the provider's clock and this one differ. */
const AFTER_MS = 30_000
/** Whoever had an agent open comes back to it first, and starts it as they did. */
const SETTLE_MS = 5_000
const LOOK_MS = 30_000
/** Between one agent and the next, so that they do not all start, or spend a new allowance, at once. */
const APART_MS = 10_000

type CarryingOpts = {
    conversations: Pick<ConversationsT, "carry" | "doing">
    store: Pick<UnfinishedT, "of" | "list" | "keep" | "forget">
    /** Whether agents may go on by themselves, as the person chose. Asked each time. */
    allowed(why: Unfinished["why"]): boolean
    now?: () => number
    settleMs?: number
    apartMs?: number
}

/** What was left unfinished in a session, as whoever has it open is told. `by`: when it goes on by itself, or null when it waits to be told. */
export type Carried = Pick<Unfinished, "why" | "at" | "until"> & { by: number | null }

/**
 * Carrying — agents that were broken off go on: after the daemon stopped under them, and after
 * the plan they think with was used up and then reset. Anything that should not be done twice, or
 * that nobody is waiting for any more, is left for a person to say.
 */
export function Carrying(opts: CarryingOpts) {
    const now = opts.now ?? Date.now
    let timer: ReturnType<typeof setTimeout> | null = null
    let stopped = false
    /** When this daemon began: what was cut off was cut off before then. */
    let began = now()

    /** When it goes on by itself, or null when it does not. */
    function by(work: Unfinished): number | null {
        if (work.ask || !opts.allowed(work.why)) return null
        if (work.why === "cut") return began - work.at <= OUTAGE_MS ? began + (opts.settleMs ?? SETTLE_MS) : null
        if (work.until === null || work.until - work.at > RESET_MS || now() - work.at > RESET_MS + OUTAGE_MS) return null
        return work.until + AFTER_MS
    }

    /** Left here, rather than being done by an agent that is up. */
    const left = (work: Unfinished): boolean => work.why === "limit" || !opts.conversations.doing(work.session)

    async function look(): Promise<void> {
        for (const work of opts.store.list()) {
            const at = by(work)
            if (stopped) return
            if (at === null || at > now() || !left(work)) continue
            try {
                await opts.conversations.carry({ session: work.session, message: { content: [words(work)], stimuli: [], channel: CARRIED }, alone: true })
            } catch (cause) {
                // It would fail the same way every time it was looked at.
                const still = opts.store.of(work.session)
                if (still) opts.store.keep({ ...still, ask: true })
                console.error(`[axond] ${work.agent} did not go on with session ${work.session}: ${cause instanceof Error ? cause.message : String(cause)}`)
            }
            await Bun.sleep(opts.apartMs ?? APART_MS)
        }
    }

    function next(ms: number): void {
        timer = setTimeout(() => {
            look().catch(cause => console.error(`[axond] what was left unfinished could not be read: ${cause instanceof Error ? cause.message : String(cause)}`))
                .finally(() => { if (!stopped) next(LOOK_MS) })
        }, ms)
        timer.unref?.()
    }

    return {
        start(): void {
            began = now()
            next(opts.settleMs ?? SETTLE_MS)
        },

        dispose(): void {
            stopped = true
            if (timer) clearTimeout(timer)
        },

        /** What a session was in the middle of when it was broken off. Null for one that was not, or is at it now. */
        async of(session: string): Promise<Carried | null> {
            const work = opts.store.of(session)
            return work && left(work) ? { why: work.why, at: work.at, until: work.until, by: by(work) } : null
        },

        /** Go on with it now. False when there is nothing to go on with. */
        async resume(session: string): Promise<boolean> {
            const work = opts.store.of(session)
            if (!work || !left(work)) return false
            await opts.conversations.carry({ session: session, message: { content: [words(work)], stimuli: [], channel: CARRIED }, alone: false })
            return true
        },

        /** Not by itself. It can still be told to. */
        async hold(session: string): Promise<void> {
            const work = opts.store.of(session)
            if (work && left(work)) opts.store.keep({ ...work, ask: true })
        },
    }
}

export type CarryingT = ReturnType<typeof Carrying>

/** What the agent is told. It knows what it was doing, and not that it was stopped. */
function words({ why, unread }: Unfinished): string {
    const said = why === "limit"
        ? "You were stopped by your model's usage limit, and can go on now. Carry on from where you stopped."
        : "The Axon daemon stopped while you were working, and you with it. You are running again now. Whatever you were in the middle of may have been done, half done or not done at all, and commands you had running were stopped: look at how things stand before you do any of it again. Then carry on from where you were."
    return unread.length === 0 ? said : `${said}\n\nThis was said to you just before, and may not have reached you:\n\n${unread.join("\n\n")}`
}
