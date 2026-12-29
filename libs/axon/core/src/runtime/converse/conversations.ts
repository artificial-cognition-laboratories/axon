import { err } from "@arcforge/err"
import type { AxonConverseDriver, AxonDriver, ConverseAnswer, ConverseBrief, ConverseCalls, ConverseConversation, ConverseHappened, ConverseHost, ConverseSaid, EngineEffort } from "@arcforge/types"
import { Heard, type HeardT } from "./heard"

type ConversationsOpts = {
    /** The driver bound NOW — read at each opening, so a model chosen while the agent runs is used from its next turn. */
    driver(): AxonConverseDriver
    host: ConverseHost
    /** Watch one conversation: what this returns is told of everything that happens in it, before the mind is — how it comes to be recorded. */
    watch(): (happened: ConverseHappened) => void
    /** A conversation that was to be gone on with is no more, and a new one was begun. */
    lost(id: string): void
}

/** One conversation: the driver's side of it, what it was opened with, and what the mind has yet to hear. */
type Open = { driver: AxonConverseDriver; brief: ConverseBrief; conversation: ConverseConversation; heard: HeardT; turning: boolean; effort: EngineEffort | null }

/**
 * Conversations — every conversation one use has open, by id.
 *
 * What a mind reaches through `converse@1`. A mind holds an id and nothing
 * else: its runs come and go, it may be in another process, and the
 * conversation outlasts them all. So what happens is kept here until the mind
 * says it has heard it, and a turn goes on whether or not anyone is asking.
 */
export function Conversations(opts: ConversationsOpts): ConverseCalls & { close(): Promise<void> } {
    const open = new Map<string, Open>()

    /** Begin with the driver bound now. What it tells reaches the watcher first, then the mind. */
    async function begin(brief: ConverseBrief, heard: HeardT): Promise<Open> {
        const driver = opts.driver()
        const effort = opts.host.effort()
        const watch = opts.watch()
        let one: Open | null = null
        const conversation = await driver.open(brief, opts.host, happened => {
            if (one && happened.kind === "ended") one.turning = false
            watch(happened)
            heard.add(happened)
        })
        one = { driver: driver, brief: brief, conversation: conversation, heard: heard, turning: false, effort: effort }
        return one
    }

    function found(id: string): Open {
        const one = open.get(id)
        if (!one) throw err("CONVERSATION_GONE", { detail: `no conversation ${id} is open here`, context: { id: id } })
        return one
    }

    /**
     * The conversation, held by the model chosen now and thinking as hard as
     * was chosen now. One chosen since it was opened takes it over between turns, by going on with it — the mind is
     * not told, for which model answers was never its business.
     */
    async function current(id: string): Promise<Open> {
        const one = found(id)
        if (one.turning || (one.driver === opts.driver() && one.effort === opts.host.effort())) return one
        await one.conversation.close()
        const { before: _taken, ...brief } = one.brief
        const next = await begin({ ...brief, resume: id }, one.heard)
        if (!next.conversation.resumed || next.conversation.id !== id) {
            open.delete(id)
            await next.conversation.close()
            throw err("CONVERSATION_GONE", { detail: `the model now chosen cannot go on with conversation ${id}`, context: { id: id } })
        }
        open.set(id, next)
        return next
    }

    const methods: Record<string, (args: Readonly<Record<string, unknown>>, signal?: AbortSignal) => Promise<unknown>> = {
        async open(args) {
            const brief = args.brief as ConverseBrief
            if (typeof brief?.instructions !== "string") throw err("SERVICE_INVALID", { detail: "open takes { instructions, resume?, before?, runs? }" })
            const already = brief.resume !== undefined && brief.before === undefined ? open.get(brief.resume) : undefined
            // Opened again by a mind that has started over: the one it has is the one it means.
            if (already) return { id: already.conversation.id, resumed: true }
            const one = await begin(brief, Heard())
            open.set(one.conversation.id, one)
            if (brief.resume !== undefined && !one.conversation.resumed) opts.lost(brief.resume)
            return { id: one.conversation.id, resumed: one.conversation.resumed }
        },

        async say(args) {
            const said = args.said as ConverseSaid
            if (typeof said?.text !== "string" || said.text === "") throw err("SERVICE_INVALID", { detail: "say takes { text }, with something to say" })
            const one = await current(args.id as string)
            one.turning = true
            await one.conversation.say(said)
        },

        async next(args, signal) {
            return found(args.id as string).heard.next(args.heard as number, signal)
        },

        async answer(args) {
            await found(args.id as string).conversation.answer(args.answer as ConverseAnswer)
        },

        async interrupt(args) {
            await found(args.id as string).conversation.interrupt()
        },
    }

    return {
        async call(method, args, signal) {
            const served = methods[method]
            if (!served) throw err("SERVICE_INVALID", { detail: `converse@1 has no ${method}`, context: { method: method } })
            return served(args, signal)
        },

        async interrupt() {
            await Promise.all([...open.values()].filter(one => one.turning).map(one => one.conversation.interrupt()))
        },

        async close() {
            const all = [...open.values()]
            open.clear()
            await Promise.all(all.map(one => one.conversation.close()))
        },
    }
}

export type ConversationsT = ReturnType<typeof Conversations>

/** The driver bound to `role`, which resolution matched as one that converses. */
export function conversing(driver: AxonDriver, role: string): AxonConverseDriver {
    if (driver.kind !== "converse") throw err("SERVICE_FAILED", { detail: `${role} is bound to a ${driver.kind ?? "generate"} engine, not one that converses` })
    return driver
}
