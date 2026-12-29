import { err } from "@arcforge/err"
import type { EscalationCall } from "@arcforge/types"
import type { Launched, LauncherT } from "../launcher/index"
import { Mind, type Change, type MindT, type Thinking } from "./mind"

type ConversationsOpts = {
    launcher: Pick<LauncherT, "launch" | "escalations" | "prefer">
    /** Whether any process on this machine is running that session. */
    running: (session: string) => boolean
    /** How long an agent nobody speaks to, doing nothing, is kept up. */
    idleMs?: number
}

/** One agent held for a person, as a client is told of it. */
export type Conversation = { session: string; booting: boolean }

/** A picture shown with a message, whole, as a data address. */
export type Picture = { uri: string; mime: string; bytes: number }

type Session = {
    agent: string
    session: string
    /** The folder the agent's work is done in, when this is what brings it up. Its own when not said. */
    workspace?: string
}

type Verdict = { allow: boolean; always: boolean }

/** An agent that is up, and what it thinks with. Null for one with no model to choose. */
type Up = { agent: Launched; mind: MindT | null }

type Held = {
    /** The agent, once it is up. Rejects when it could not start. */
    ready: Promise<Up>
    booting: boolean
    /** Approvals waiting on the person, by the id the session log names them with. */
    asked: Map<string, (verdict: Verdict) => void>
    /** Wakes under way. */
    runs: Set<string>
    /** A mind on its own clock is waiting on something it began: a model at a long step says nothing for as long as it takes. */
    working: boolean
    /** When it last did or was told anything. */
    touched: number
    unwatch: (() => void) | null
}

const IDLE_MS = 30 * 60_000

/** The surface a chat's words arrive on: the one a person at this machine speaks through. */
const CHANNEL = "terminal"

/**
 * Conversations — agents held for a person who is not in a terminal: what an
 * editor's chat speaks through.
 *
 * Only speaking crosses here. What the agent says and does is in its session
 * log, which every surface already reads, so there is no second stream to
 * disagree with it.
 *
 * An agent left alone stops itself, and speaking to it again carries on from
 * its log. That is why `say` names the agent as well as the session: whether
 * it is up at that moment is not the caller's to know.
 */
export function Conversations(opts: ConversationsOpts) {
    const idleMs = opts.idleMs ?? IDLE_MS
    const held = new Map<string, Held>()
    let sweeping: ReturnType<typeof setInterval> | null = null

    function of(session: string): Held {
        const conversation = held.get(session)
        if (!conversation) throw err("AGENT_NOT_FOUND", { detail: `no conversation with session ${session} is open here`, context: { session: session } })
        return conversation
    }

    /** The agent behind a session, booted if it is not up. Asking twice while it boots waits for the one boot. */
    async function up(input: Session): Promise<Up> {
        const known = held.get(input.session)
        if (known && (known.booting || opts.running(input.session))) return known.ready
        // Its process went without us: stopped from outside, or crashed.
        if (known) await release(input.session)
        if (opts.running(input.session)) {
            throw err("SESSION_ALREADY_RUNNING", { detail: "another process is running this session", context: { session: input.session } })
        }
        return boot(input)
    }

    async function start(input: Session): Promise<Up> {
        const agent = await opts.launcher.launch(input.agent, { session: input.session, ...(input.workspace !== undefined ? { workspace: input.workspace } : {}) })
        const mind = agent.engines ? Mind({ engines: agent.engines, record: agent.record }) : null
        await mind?.restore()
        return { agent: agent, mind: mind }
    }

    function boot(input: Session): Promise<Up> {
        const conversation: Held = {
            ready: start(input),
            booting: true,
            asked: new Map(),
            runs: new Set(),
            working: false,
            touched: Date.now(),
            unwatch: null,
        }
        held.set(input.session, conversation)
        conversation.ready = conversation.ready.then(
            launched => {
                conversation.booting = false
                conversation.touched = Date.now()
                conversation.unwatch = launched.agent.bus.onAny((type, event) => observe(conversation, type, event))
                sweeping ??= setInterval(sweep, Math.min(idleMs, 60_000))
                sweeping.unref?.()
                return launched
            },
            (cause: unknown) => {
                held.delete(input.session)
                throw cause
            },
        )
        return conversation.ready
    }

    function observe(conversation: Held, type: string, event: unknown): void {
        // Sampled on a timer whether or not it does anything.
        if (type === "axon:usage") return
        conversation.touched = Date.now()
        if (type === "cognet:activity") conversation.working = (event as { data: { working: string[] } }).data.working.length > 0
        if (!type.startsWith("kernel:run:")) return
        const run = (event as { context?: { runId?: string } }).context?.runId ?? ""
        if (type === "kernel:run:start") conversation.runs.add(run)
        else conversation.runs.delete(run)
    }

    /** Put a question to the person, and wait for as long as they take. */
    function ask(request: { call: string; sessionId: string }): Promise<Verdict> {
        const conversation = held.get(request.sessionId)
        if (!conversation) return Promise.resolve({ allow: false, always: false })
        return new Promise(settle => { conversation.asked.set(request.call, settle) })
    }

    function sweep(): void {
        for (const [session, conversation] of held) {
            if (conversation.booting) continue
            const busy = conversation.runs.size > 0 || conversation.working || conversation.asked.size > 0
            const gone = !opts.running(session)
            if (!gone && (busy || Date.now() - conversation.touched < idleMs)) continue
            release(session).catch(cause => console.error(`[axond] conversation ${session} did not close: ${cause instanceof Error ? cause.message : String(cause)}`))
        }
        if (held.size === 0) rest()
    }

    function rest(): void {
        if (sweeping) clearInterval(sweeping)
        sweeping = null
    }

    /** Let one go: what it was asking is refused, and it shuts down through its link, which closes its log. */
    async function release(session: string): Promise<void> {
        const conversation = held.get(session)
        if (!conversation) return
        held.delete(session)
        conversation.unwatch?.()
        for (const answer of conversation.asked.values()) answer({ allow: false, always: false })
        conversation.asked.clear()
        await (await conversation.ready).agent.stop()
    }

    return {
        /** Every agent held here. */
        async list(): Promise<Conversation[]> {
            return [...held].filter(([session, { booting }]) => booting || opts.running(session)).map(([session, { booting }]) => ({ session: session, booting: booting }))
        },

        /** Start a session with an agent, or take up a finished one. Resolves once it can be spoken to. */
        async open(input: Session): Promise<void> {
            await up(input)
        },

        /** Say something. Joins the turn under way, or starts one; resolves once it is in the agent's log. */
        async say(input: Session & { text: string; pictures?: Picture[] }): Promise<void> {
            const launched = await up(input)
            of(input.session).touched = Date.now()
            await launched.agent.link.ingest({
                content: input.text,
                channel: CHANNEL,
                ...(input.pictures?.length ? { stimuli: input.pictures.map(shown) } : {}),
            })
        },

        /** What the agent thinks with, and what it could. Brings it up, since only it knows what fits. */
        async thinking(input: Session): Promise<Thinking> {
            const { mind } = await up(input)
            return mind ? await mind.look() : { model: null, effort: null, choices: [] }
        },

        /** Change what it thinks with, from its next thought on, in this session only. */
        async rethink(input: Session & Change): Promise<Thinking> {
            const { mind } = await up(input)
            if (!mind) throw err("MODEL_UNAVAILABLE", { detail: "this agent has no model to choose", context: { session: input.session } })
            of(input.session).touched = Date.now()
            await mind.choose({ ...(input.model !== undefined ? { model: input.model } : {}), ...(input.effort !== undefined ? { effort: input.effort } : {}) })
            return await mind.look()
        },

        /** Make a model the one an agent starts with, by writing it in the agent's config. */
        async prefer(input: { agent: string; model: string }): Promise<void> {
            await opts.launcher.prefer(input.agent, input.model)
        },

        /** Stop what it is doing. It stays up. */
        async interrupt(session: string): Promise<void> {
            (await of(session).ready).agent.link.interrupt("user")
        },

        /** Answer an approval. False when it is no longer being asked. */
        async answer(input: { session: string; id: string } & Verdict): Promise<boolean> {
            const { asked } = of(input.session)
            const settle = asked.get(input.id)
            if (!settle) return false
            asked.delete(input.id)
            settle({ allow: input.allow, always: input.always })
            return true
        },

        close: release,

        /**
         * Decide an escalation for an agent this daemon supervises.
         *
         * Only a held conversation has a person to ask. Everything else — a
         * job, a schedule — is refused, as it is where there is no decider.
         */
        async decide(context: { agent: string; sessionId: string }, call: EscalationCall): Promise<boolean> {
            const conversation = held.get(context.sessionId)
            if (!conversation) return false
            const escalations = await opts.launcher.escalations()
            // The surface that answers. The same one every time, so registering it again changes nothing.
            escalations.handle(ask)
            return escalations.decide(context, call)
        },

        /** Stop watching for idle agents. The agents themselves are the agents domain's to stop. */
        dispose(): void {
            rest()
            for (const conversation of held.values()) conversation.unwatch?.()
            held.clear()
        },
    }
}

/** A picture as the agent sees it, called what the message calls it. */
function shown(picture: Picture, index: number) {
    return {
        type: "cognet:stimulus:visual" as const,
        data: { channel: CHANNEL, kind: "image" as const, caption: `[Image #${index + 1}]`, ref: picture },
    }
}

export type ConversationsT = ReturnType<typeof Conversations>
