import { err, errorMap, isAxonError } from "@arcforge/err"
import type { Message } from "@arcforge/platform/build/runtime"
import type { Launched, LaunchInput, Place } from "../launcher/index"
import { Asks } from "./asks"
import { engines } from "./engines"
import { Feed, type Following } from "./feed"
import type { Described, FeedEvent, Frame, Standing } from "./frames"
import { Mind, type MindT } from "./mind"
import { Talk, type TalkT } from "./talk"
import type { UnfinishedT } from "./unfinished"
import { Work, type WorkT } from "./work"

/** The surface a chat's words arrive on: the one a person at this machine speaks through. */
export const CHANNEL = "terminal"

/** A mind on its own clock was told something, or has read it. */
const READING: ReadonlySet<string> = new Set(["cognet:stimulus:text", "cognet:taken", "cognet:settled"])

/** Events a joining follower is sent at a time. */
const PAGE = 1_000

/** An agent that is up: talking to it, and what it thinks with. `mind` is null for one with no model to choose. */
export type Up = { agent: Launched; mind: MindT | null; talk: TalkT; work: WorkT }

type HeldOpts = {
    session: string
    /** Bring the agent up, telling how it goes. */
    launch(tell: Pick<LaunchInput, "onProgress" | "onTiming">): Promise<Launched>
    /** The world it was sent into: it stays for as long as that does. */
    place: Place | null
    /** How it was started: what starts it the same way again. */
    started: Started
    /** Where what it is in the middle of is kept. */
    unfinished: Pick<UnfinishedT, "of" | "keep" | "forget">
}

/** What an agent was started with. `attachment`: who started it, when whoever did has it open. */
export type Started = { agent: string; session: string; attachment?: string } & Pick<LaunchInput, "workspace" | "env" | "host" | "control">

/**
 * How it ends: `stopped` for good; `restarting`, when whoever follows it is to come back and find
 * it up again; `idle`, when nobody was speaking to it; `cut`, when the daemon goes and leaves it be.
 */
export type Ending = "stopped" | "idle" | "restarting" | "cut"

/**
 * Held — one agent the daemon runs for whoever talks to it: its queue, its approvals, and the feed
 * everyone who has it open follows. Boots on construction; `ready` settles when it can be spoken to.
 */
export function Held(opts: HeldOpts) {
    const feed = Feed()
    const asks = Asks({ changed: changed })
    /** Everyone who has it open, by the name they gave, and whether they follow all of it. */
    const attached = new Map<string, { following: Following }>()
    let up: Up | null = null
    let unwatch: (() => void) | null = null
    /** When it last did or was told anything. */
    let touched = Date.now()
    let telling = false

    const ready = boot()

    async function boot(): Promise<Up> {
        const agent = await opts.launch({
            onProgress: progress => feed.tell({ kind: "progress", progress: progress }),
            onTiming: timing => feed.tell({ kind: "timing", timing: timing }),
        })
        const mind = agent.engines ? Mind({ engines: agent.engines, record: agent.record }) : null
        const talk = Talk({
            continuous: agent.blueprint.cognet.mode.kind !== "invocation",
            request: message => agent.link.request({ ...message, channel: message.channel ?? CHANNEL }),
            ingest: message => agent.link.ingest({ ...words(message), channel: message.channel ?? CHANNEL }),
            script: (name, args) => script(agent, name, args),
            interrupt: () => agent.link.interrupt("user"),
            background: () => agent.background(),
            newest: () => agent.record.entries.at(-1)?.time.seq,
            changed: changed,
        })
        const work = Work({
            agent: opts.started.agent, session: opts.session, ...(opts.started.workspace === undefined ? {} : { workspace: opts.started.workspace }),
            store: opts.unfinished, turns: agent.blueprint.cognet.mode.kind === "invocation" ? true : null,
        })
        // What its mind is made of is said as it starts, before anyone could listen.
        for (const event of [...agent.record.log, ...agent.record.kernelLog] as readonly FeedEvent[]) if (event.type === "cognet:schedule:declare") work.heard(event.type, event)
        unwatch = agent.bus.onAny((type, event) => observe({ talk: talk, work: work, agent: agent }, type, event))
        await mind?.restore()
        up = { agent: agent, mind: mind, talk: talk, work: work }
        touched = Date.now()
        return up
    }

    function observe({ talk, work, agent }: Omit<Up, "mind">, type: string, event: unknown): void {
        if (type === "agent:printed") return feed.tell({ kind: "printed", text: (event as { data: { text: string } }).data.text })
        // Before word of the reload that brought it, so whoever hears that finds it changed.
        if (type === "axon:reload:complete") feed.tell({ kind: "blueprint", blueprint: shown(agent.blueprint) })
        feed.tell({ kind: "events", events: [event as FeedEvent] })
        // Sampled on a timer whether or not it does anything.
        if (type === "axon:usage") return
        touched = Date.now()
        work.heard(type, event)
        talk.heard(type, event)
        // What it has read and what it has not is part of what is kept.
        if (READING.has(type)) work.stands(talk.state(), talk.waiting())
        if (type.startsWith("axon:model:") || type.startsWith("axon:reload:")) changed()
    }

    /** Tell everyone where things stand, once for however much just changed. */
    function changed(): void {
        // At once, and not with the telling: the daemon may be gone before that.
        if (up) up.work.stands(up.talk.state(), up.talk.waiting())
        if (telling) return
        telling = true
        queueMicrotask(() => {
            telling = false
            const standing = stands()
            if (standing) feed.tell({ kind: "standing", standing: standing })
        })
    }

    function stands(): Standing | null {
        if (!up) return null
        const { agent, talk } = up
        return { talk: talk.state(), asks: asks.list(), engines: engines.standing(agent.engines, Object.keys(agent.blueprint.cognet.uses ?? {})) }
    }

    function described({ agent }: Up): Described {
        return {
            session: opts.session, name: agent.name, root: agent.root, workspace: agent.workspace, pid: agent.pid, tier: agent.tier,
            blueprint: shown(agent.blueprint), kernelFloor: agent.record.kernelFloor, kept: opts.place !== null,
        }
    }

    return {
        ready: ready,
        asks: asks,
        attached: attached,
        place: opts.place,
        started: opts.started,
        get up(): Up | null { return up },
        get touched(): number { return touched },
        touch(): void { touched = Date.now() },
        changed: changed,
        standing: stands,

        /** Whether it is doing something, or someone would miss it. */
        wanted(): boolean {
            return opts.place !== null || up === null || up.talk.state().busy || up.talk.state().background > 0 || asks.list().length > 0 || [...attached.values()].some(({ following }) => following === "all")
        },

        /**
         * Everything about it from here on, starting with its boot if that is under way. `after`: the
         * newest event the follower has, when it is coming back; what it may have missed is sent again,
         * and it drops what it has already got.
         */
        async *follow(input: { attachment: string; following: Following; after?: number }, signal?: AbortSignal): AsyncGenerator<Frame> {
            const { attachment, following } = input
            const place = { following: following }
            attached.set(attachment, place)
            const follower = feed.follow(following, signal, () => {
                // Whoever came back before their old connection was noticed gone is still here.
                if (attached.get(attachment) === place) attached.delete(attachment)
                touched = Date.now()
            })
            // A boot that fails is thrown to whoever follows, after how it went.
            let failed: { cause: unknown } | null = null
            ready.then(now => {
                follower.put({ kind: "ready", agent: described(now) })
                if (following === "all") for (const events of missed(now.agent.record, input.after)) follower.put({ kind: "events", events: events })
                follower.put({ kind: "live" })
                const standing = stands()
                if (standing) follower.put({ kind: "standing", standing: standing })
                follower.open()
            }).catch((cause: unknown) => { failed = { cause: cause }; follower.end() })
            yield* follower.read()
            if (failed) throw (failed as { cause: unknown }).cause
        },

        /** Let it go. */
        end(how: Ending): void {
            unwatch?.()
            up?.work.end(how === "restarting" ? "stopped" : how)
            asks.refuse()
            const working = up?.talk.state().busy === true
            up?.talk.dispose()
            // Nobody is waiting for the rest of it, and it would be waited out.
            if (how !== "cut" && working && up) cut(up.agent)
            feed.end(how === "stopped" || how === "idle")
        },
    }
}

export type HeldT = ReturnType<typeof Held>

/** Break off what it is doing. One whose process went first has nothing to break off, and is still to be let go of. */
function cut(agent: Launched): void {
    try {
        agent.link.interrupt("shutdown")
    } catch (cause) {
        if (!isAxonError(cause) || cause.code !== errorMap.LINK_PEER_CLOSED.code) throw cause
    }
}

/** A script is the agent's own code, run where it lives. */
async function script(agent: Launched, name: string, args: Record<string, unknown>): Promise<void> {
    const result = await agent.link.run(`await axon.scripts.request(${JSON.stringify(name)}, JSON.parse(${JSON.stringify(JSON.stringify(args))}))`)
    if (!result.ok) throw err("SCRIPT_FAILED", { detail: result.error?.message ?? `script "${name}" failed`, context: { script: name } })
}

/** One thing said is a string to the agent, several a list. */
function words({ content, stimuli }: Message): { content: string | string[]; stimuli?: Message["stimuli"] } {
    return { content: content.length === 1 ? content[0]! : content, ...(stimuli.length > 0 ? { stimuli: stimuli } : {}) }
}

/** A blueprint without its secrets: what the agent was given to run with is nobody else's. */
export function shown(blueprint: Launched["blueprint"]): Launched["blueprint"] {
    const { hostEnv: _, ...rest } = blueprint
    return { ...rest, env: {} }
}

/** How far back a returning follower is sent things again: events a moment apart may be told out of order. */
const OVERLAP = 500

/** The log in the order it happened, from a little before `after`, a page at a time. */
function missed(record: Launched["record"], after?: number): FeedEvent[][] {
    const from = after === undefined ? -1 : after - OVERLAP
    const events = [record.log, record.kernelLog, record.entries].flatMap(part => (part as readonly FeedEvent[]).filter(event => event.time.seq > from))
    events.sort((left, right) => left.time.seq - right.time.seq)
    return Array.from({ length: Math.ceil(events.length / PAGE) }, (_, page) => events.slice(page * PAGE, (page + 1) * PAGE))
}
