import type { ConversationsT } from "../conversations/index"
import { Capture, type CaptureOpts, type CaptureT } from "./capture"
import { Share, type ShareT, type Size } from "./share"

/** Said when nothing else is, so that a watcher that vanished without a word is noticed. */
const BEAT_MS = 15_000

/** How long a share goes on with nobody watching it, ms: long enough for a window to reload. */
const UNWATCHED_MS = 5_000

/** One screen or window an agent is being shown. */
export type Shared = { /** The stream it is, in the agent's senses. */ channel: string; /** Null while it is being picked. */ size: Size | null; /** Whether the agent's mind takes it in. One that does not is still shown it, and never looks. */ taken: boolean }

/** What one session is being shown, and what went wrong with the last of it, until another is begun. */
export type Sharing = { shares: Shared[]; problem: string | null }

type Session = { agent: string; session: string; workspace?: string }

type SharesOpts = {
    conversations: Pick<ConversationsT, "open" | "sense" | "takes" | "commit">
    capture?: (opts: CaptureOpts) => CaptureT
    /** How long a share goes on with nobody watching it, ms. */
    unwatchedMs?: number
}

/**
 * Shares — the screens and windows lent to agents. A share belongs to a session, not to a body:
 * it goes on through the agent's restarts, whatever world it is in, and ends with the agent.
 *
 * It also ends when nobody is watching it any more: the chat was closed, or the editor quit or
 * crashed. Nobody's screen is recorded with nothing on it to say so.
 */
export function Shares(opts: SharesOpts) {
    const { conversations } = opts
    const capture = opts.capture ?? Capture
    const lent = new Map<string, Map<string, ShareT>>()
    const problems = new Map<string, string>()
    const watchers = new Map<string, Set<() => void>>()
    const unwatched = new Map<string, ReturnType<typeof setTimeout>>()

    function changed(session: string): void {
        for (const watcher of watchers.get(session) ?? []) watcher()
    }

    function takeBack(session: string, channel?: string): void {
        for (const share of [...lent.get(session)?.values() ?? []]) if (channel === undefined || share.channel === channel) share.stop()
    }

    /** Somebody came to watch a session, or left it: what nobody watches is taken back, unless they return in time. */
    function attended(session: string): void {
        clearTimeout(unwatched.get(session))
        unwatched.delete(session)
        if (watchers.has(session) || !lent.has(session)) return
        unwatched.set(session, setTimeout(() => {
            unwatched.delete(session)
            takeBack(session)
        }, opts.unwatchedMs ?? UNWATCHED_MS))
    }

    function now(session: string): Sharing {
        return {
            shares: [...lent.get(session)?.values() ?? []].map(share => ({ channel: share.channel, size: share.size, taken: conversations.takes({ session: session, channel: share.channel }) })),
            problem: problems.get(session) ?? null,
        }
    }

    function free(taken: Map<string, ShareT>): string {
        for (let nth = 1; ; nth++) {
            const channel = nth === 1 ? "/screen" : `/screen/${nth}`
            if (!taken.has(channel)) return channel
        }
    }

    function over(session: string, channel: string, cause?: unknown): void {
        const shares = lent.get(session)
        shares?.delete(channel)
        if (shares?.size === 0) lent.delete(session)
        if (cause !== undefined) {
            const why = cause instanceof Error ? cause.message : String(cause)
            problems.set(session, why)
            console.error(`[axond] ${session} is no longer shown ${channel}: ${why}`)
        }
        changed(session)
    }

    return {
        /** Lend an agent a screen or a window: the desktop asks which. Starts the agent if it isn't up. Resolves with its channel, while the person is still choosing. */
        async start(input: Session): Promise<string> {
            const { session } = input
            const shares = lent.get(session) ?? new Map<string, ShareT>()
            const channel = free(shares)
            problems.delete(session)
            const share = Share({
                channel: channel,
                capture: capture,
                send: picture => conversations.sense({ session: session, ...picture }),
                record: async (type, data) => { await conversations.commit({ session: session, type: type, data: data }) },
                changed: () => changed(session),
                ended: cause => over(session, channel, cause),
            })
            lent.set(session, shares.set(channel, share))
            attended(session)
            changed(session)
            // Meanwhile, so that it is there to see what is picked.
            try {
                await conversations.open(input)
            } catch (cause) {
                share.stop()
                throw cause
            }
            return channel
        },

        /** Take one back, or all of them. */
        async stop(input: { session: string; channel?: string }): Promise<void> {
            takeBack(input.session, input.channel)
        },

        /** A session's agent has stopped, and its shares end with it. */
        left(session: string): void {
            for (const share of [...lent.get(session)?.values() ?? []]) share.drop()
        },

        /** What a session is being shown, now and whenever that changes. */
        async *watch(session: string, signal?: AbortSignal): AsyncGenerator<Sharing> {
            let wake: () => void = () => {}
            const watcher = (): void => wake()
            const all = watchers.get(session) ?? new Set()
            watchers.set(session, all.add(watcher))
            attended(session)
            signal?.addEventListener("abort", watcher, { once: true })
            try {
                while (!signal?.aborted) {
                    // Listening before it is told, or what changes meanwhile is missed.
                    const next = new Promise<void>(resolve => { wake = resolve })
                    const beat = setTimeout(watcher, BEAT_MS)
                    yield now(session)
                    await next
                    clearTimeout(beat)
                }
            } finally {
                all.delete(watcher)
                if (all.size === 0 && watchers.get(session) === all) watchers.delete(session)
                attended(session)
            }
        },

        /** The daemon is stopping: nothing goes on recording a screen without it. */
        dispose(): void {
            for (const timer of unwatched.values()) clearTimeout(timer)
            unwatched.clear()
            for (const shares of lent.values()) for (const share of [...shares.values()]) share.drop()
        },
    }
}

export type SharesT = ReturnType<typeof Shares>
