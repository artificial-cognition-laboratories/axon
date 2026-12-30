import { randomUUID } from "node:crypto"
import { err } from "@arcforge/err"
import type { Message } from "@arcforge/platform/build/runtime"
import type { DuringOptions } from "@arcforge/platform/build/project"
import type { AxonBlueprint, AxonEventMap, AxonStimulusInput, EscalationCall, PromptRequest, ServeInput } from "@arcforge/types"
import type { DoorsT, LaunchInput, LauncherT, Place } from "../launcher/index"
import type { Verdict } from "./asks"
import { engines, type EngineAnswer, type EngineAsk } from "./engines"
import type { Following } from "./feed"
import type { Frame } from "./frames"
import { CHANNEL, Held, shown, type HeldT, type Started, type Up } from "./held"
import type { Change, Thinking } from "./mind"
import type { PlacesT } from "./places"

type ConversationsOpts = {
    launcher: Pick<LauncherT, "launch" | "escalations" | "prefer" | "undisturbed">
    /** The agents running on this machine, whoever runs them, and word of them coming and going. */
    machine: { running(session: string): boolean; watch(listener: () => void): () => void }
    /** Which world each session was sent into, and the way back to it. */
    places: Pick<PlacesT, "of" | "keep" | "forget">
    doors: Pick<DoorsT, "ready" | "again">
    /** How long an agent nobody speaks to, doing nothing, is kept up. */
    idleMs?: number
}

/** One agent held here, as a client is told of it. */
export type Conversation = {
    session: string
    booting: boolean
    /** Its name and project folder, once it is up. */
    agent?: { name: string; root: string }
}

/** A picture shown with a message, whole, as a data address. */
export type Picture = { uri: string; mime: string; bytes: number }

type Session = {
    agent: string
    session: string
    /** The folder the agent's work is done in, when this is what brings it up. Its own when not said. */
    workspace?: string
}

/** Opening an agent to follow it. What says how to start it counts only if this is what does. */
export type AttachInput = Session & Pick<LaunchInput, "env" | "host" | "control"> & {
    /** Who is following: a name of their own making, the same when they come back. */
    attachment: string
    /** Everything, or only where things stand. Only the first starts an agent, or keeps one up. */
    following: Following
    /** The newest event they have, when they are coming back. */
    after?: number
}

/** Which world an agent starts in. */
type Bound = {
    /** Null for none: its own address is what counts, unless it was `taken out` of one. */
    place: Place | null
    /** It was in it before: the way in is found again first. */
    returning?: boolean
    /** It was taken out of the world it was in, and goes to none, its own address included. */
    out?: boolean
    /** Done once the same session is let go of elsewhere, and can be started. */
    after?: Promise<void>
}

const IDLE_MS = 30 * 60_000

/**
 * Conversations — the agents the daemon runs for whoever talks to them: a terminal, an editor, the
 * game, or all of them at once. Whoever has one open follows the same feed, speaks into the same
 * queue, and sees the same approvals.
 *
 * An agent left alone stops itself, and speaking to it again carries on from its log. That is why
 * `say` names the agent as well as the session: whether it is up at that moment is not the
 * caller's to know. One sent into a world stays for as long as the world does.
 */
export function Conversations(opts: ConversationsOpts) {
    const idleMs = opts.idleMs ?? IDLE_MS
    const held = new Map<string, HeldT>()
    let sweeping: ReturnType<typeof setInterval> | null = null
    let unwatch: (() => void) | null = null
    let disposed = false

    async function of(session: string): Promise<Up> {
        const conversation = held.get(session)
        if (!conversation) throw err("AGENT_NOT_FOUND", { detail: `no conversation with session ${session} is open here`, context: { session: session } })
        return conversation.ready
    }

    /** The agent behind a session, starting it if it is not up. Asking twice while it boots gives the one boot. */
    async function hold(input: Session & Partial<AttachInput>): Promise<HeldT> {
        const known = held.get(input.session)
        if (known && (known.up === null || opts.machine.running(input.session))) return known
        // Its process went without us: stopped from outside, or crashed.
        if (known) await release(input.session)
        if (opts.machine.running(input.session)) {
            throw err("SESSION_ALREADY_RUNNING", { detail: "another process is running this session", context: { session: input.session } })
        }
        // Someone else may have started it while that was let go of.
        return held.get(input.session) ?? boot(input, { place: opts.places.of(input.session), returning: true })
    }

    async function up(input: Session): Promise<Up> {
        const conversation = await hold(input)
        const now = await conversation.ready
        conversation.touch()
        return now
    }

    function boot(input: Started, { place, returning, out, after }: Bound): HeldT {
        if (disposed) throw err("DAEMON_NOT_RUNNING", { detail: "the daemon is stopping" })
        const conversation = Held({
            session: input.session,
            place: place,
            started: startedWith(input),
            async launch(tell) {
                await after
                const world = place && returning ? await opts.doors.again(place) : place
                return opts.launcher.launch(input.agent, {
                    session: input.session,
                    ...(input.workspace !== undefined ? { workspace: input.workspace } : {}),
                    ...(input.env ? { env: input.env } : {}),
                    ...(input.host ? { host: input.host } : {}),
                    ...(input.control ? { control: input.control } : {}),
                    ...(world ? { connect: world.world } : out ? { connect: null } : {}),
                    ...tell,
                })
            },
        })
        held.set(input.session, conversation)
        conversation.ready.then(watch, () => { if (held.get(input.session) === conversation) held.delete(input.session) })
        return conversation
    }

    /** Agents are held: notice the ones that go, and stop the ones left alone. */
    function watch(): void {
        if (disposed || sweeping) return
        sweeping = setInterval(sweep, Math.min(idleMs, 60_000))
        sweeping.unref?.()
        unwatch = opts.machine.watch(reap)
    }

    function rest(): void {
        if (sweeping) clearInterval(sweeping)
        sweeping = null
        unwatch?.()
        unwatch = null
    }

    function letGo(session: string): void {
        release(session).catch(cause => console.error(`[axond] conversation ${session} did not close: ${cause instanceof Error ? cause.message : String(cause)}`))
    }

    /** Whoever has a gone agent open is told so now, not when they next speak. */
    function reap(): void {
        for (const [session, conversation] of held) if (conversation.up && !opts.machine.running(session)) letGo(session)
    }

    function sweep(): void {
        reap()
        for (const [session, conversation] of held) if (!conversation.wanted() && Date.now() - conversation.touched >= idleMs) letGo(session)
        if (held.size === 0) rest()
    }

    /** Let one go: what it was asking is refused, and it shuts down through its link, which closes its log. */
    async function release(session: string): Promise<void> {
        const conversation = held.get(session)
        if (!conversation) return
        held.delete(session)
        const settled = await conversation.ready.catch(() => null)
        conversation.end("stopped")
        await settled?.agent.stop()
    }

    /** Start one again in another world, or in none: the same session, started as it was. Whoever has it open comes back to it. */
    async function restart(session: Session, place: Place | null): Promise<void> {
        const known = held.get(session.session)
        if (!known && opts.machine.running(session.session)) {
            throw err("SESSION_ALREADY_RUNNING", { detail: "another process is running this session", context: { session: session.session } })
        }
        const { env, ...started }: Started = known?.started ?? session
        // Where it was sent when it was started no longer counts.
        const { AXON_CONNECT: _, ...kept } = env ?? {}
        const stopped = known?.ready.then(({ agent }) => agent.stop(), () => { /* it never came up */ })
        known?.end("restarting")
        await boot({ ...started, env: kept }, { place: place, out: place === null, ...(stopped ? { after: stopped } : {}) }).ready
    }

    return {
        /** Every agent held here. */
        async list(): Promise<Conversation[]> {
            return [...held].filter(([session, { up }]) => up === null || opts.machine.running(session)).map(([session, { up }]) => ({
                session: session, booting: up === null, ...(up ? { agent: { name: up.agent.name, root: up.agent.root } } : {}),
            }))
        },

        /** Start a session with an agent, or take up a finished one. Resolves once it can be spoken to. */
        async open(input: Session): Promise<void> {
            await up(input)
        },

        /** Start an agent in a world that is ready for it. It stays until the world goes. */
        async send(input: { agent: string; place: Place }): Promise<{ session: string; name: string }> {
            const session = randomUUID()
            const { agent } = await boot({ agent: input.agent, session: session }, { place: input.place }).ready
            opts.places.keep(session, input.place)
            return { session: session, name: agent.name }
        },

        /**
         * Send an agent into a world, wherever it is now, or out of the one it's in (`to: null`),
         * in the same session. It only knows its world from its start, so it starts again: what it
         * is doing is broken off. The world is made ready first, so one that can't be gone into
         * leaves it as it was. Resolves with the world's address once it can be spoken to there.
         */
        async move(input: Session & { to: string | null }): Promise<string | null> {
            const { to, ...session } = input
            const place = to === null ? null : await opts.doors.ready(to)
            const before = opts.places.of(input.session)
            if (place && before?.world === place.world && opts.machine.running(input.session)) return place.world
            const settle = (now: Place | null): void => now ? opts.places.keep(input.session, now) : opts.places.forget(input.session)
            settle(place)
            try {
                await restart(session, place)
            } catch (cause) {
                settle(before)
                throw cause
            }
            return place?.world ?? null
        },

        /** The world a session's agent is in, or goes back to when it's spoken to. Null for none. */
        async world(session: string): Promise<string | null> {
            return opts.places.of(session)?.world ?? held.get(session)?.started.env?.AXON_CONNECT ?? null
        },

        /** A world is gone, and with it whoever was sent there. */
        left(world: string): void {
            for (const [session, { place }] of held) if (place?.world === world) letGo(session)
        },

        /**
         * Follow an agent: its log so far, then everything as it happens, until it stops or the
         * follower goes. Following all of one starts it if it is not up.
         */
        async *attach(input: AttachInput, signal?: AbortSignal): AsyncGenerator<Frame> {
            const conversation = input.following === "all" ? await hold(input) : held.get(input.session)
            if (!conversation) return yield { kind: "closed" }
            yield* conversation.follow(input, signal)
        },

        /** Someone who started an agent is done with it: it stops, unless anyone else has it open. */
        async leave(input: { session: string; attachment: string }): Promise<boolean> {
            const conversation = held.get(input.session)
            if (!conversation) return false
            conversation.attached.delete(input.attachment)
            if (conversation.place || conversation.started.attachment !== input.attachment || conversation.attached.size > 0) return false
            letGo(input.session)
            return true
        },

        /** Say something: it joins the turn under way at its next step, or starts one. Resolves once it is in the agent's log, or in its queue. */
        async say(input: Session & { text: string; pictures?: Picture[]; stimuli?: AxonStimulusInput[] }): Promise<void> {
            const { talk } = await up(input)
            await talk.say({ content: [input.text], stimuli: [...(input.stimuli ?? []), ...(input.pictures ?? []).map(pictured)] })
        },

        /** Say something to an agent the speaker has open: any number of things at once, with whatever goes along. */
        async tell(input: { session: string; message: Message }): Promise<void> {
            await (await of(input.session)).talk.say(input.message)
        },

        /** Run one of its scripts, after whatever is under way. Resolves with the script. */
        async script(input: { session: string; name: string; args: Record<string, unknown> }): Promise<void> {
            await (await of(input.session)).talk.script(input.name, input.args)
        },

        /** Run code where the agent's own runs, as a person at its console does. */
        run: async (input: { session: string; code: string }) => (await of(input.session)).agent.link.run(input.code),

        prompts: async (input: { session: string; request: PromptRequest }) => (await of(input.session)).agent.link.prompts(input.request),

        /** Serve the agent on a port of its own, as `axon dev` does. */
        serve: async (input: { session: string; on: ServeInput }) => (await of(input.session)).agent.link.serve(input.on),

        /** Take up what its project says now, and say what that is. */
        async reload(session: string): Promise<AxonBlueprint> {
            const { agent } = await of(session)
            await agent.reload()
            return shown(agent.blueprint)
        },

        /** Write something a surface did to the agent in the agent's log. */
        async commit(input: { session: string; type: keyof AxonEventMap; data: AxonEventMap[keyof AxonEventMap] }): Promise<unknown> {
            return await (await of(input.session)).agent.record.commit(input.type, input.data)
        },

        /** Ask about, or change, what it thinks with, a step at a time: see `rethink` for the whole of it. */
        async engine(input: { session: string; ask: EngineAsk }): Promise<EngineAnswer> {
            const { agent } = await of(input.session)
            const answer = await engines.ask(agent.engines, input.ask)
            const conversation = held.get(input.session)
            conversation?.changed()
            return { answer: answer, engines: conversation?.standing()?.engines ?? null }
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
            await mind.choose({ ...(input.model !== undefined ? { model: input.model } : {}), ...(input.effort !== undefined ? { effort: input.effort } : {}) })
            return await mind.look()
        },

        /** Make a model the one an agent starts with, by writing it in the agent's config. */
        async prefer(input: { agent: string; model: string }): Promise<void> {
            await opts.launcher.prefer(input.agent, input.model)
        },

        /** Stop what it is doing. It stays up, and what is waiting to be said to it is said now. */
        async interrupt(session: string): Promise<boolean> {
            return (await of(session)).talk.interrupt()
        },

        /** Answer an approval. False when it is no longer being asked: the first answer is the answer. */
        async answer(input: { session: string; id: string } & Verdict): Promise<boolean> {
            await of(input.session)
            return held.get(input.session)?.asks.answer(input.id, { allow: input.allow, always: input.always }) ?? false
        },

        /** Shut the agent down, whoever has it open. */
        close: release,

        /** Leave an agent's folder be for as long as this is followed: someone is rewriting it. */
        async *undisturbed(input: { root: string } & DuringOptions, signal?: AbortSignal): AsyncGenerator<"held"> {
            let done: () => void = () => {}
            const over = new Promise<void>(resolve => { done = resolve })
            signal?.addEventListener("abort", done, { once: true })
            const began = Promise.withResolvers<void>()
            const resting = opts.launcher.undisturbed(input.root, () => { began.resolve(); return over }, { selfReloads: input.selfReloads === true })
            resting.catch(began.reject)
            try {
                await began.promise
                yield "held"
                await over
            } finally {
                done()
            }
        },

        /**
         * Decide an escalation for an agent this daemon supervises.
         *
         * Only a held conversation has a person to ask. Everything else — a
         * job, a schedule — is refused, as it is where there is no decider.
         */
        async decide(context: { agent: string; sessionId: string }, call: EscalationCall): Promise<boolean> {
            if (!held.has(context.sessionId)) return false
            const escalations = await opts.launcher.escalations()
            // The surface that answers. The same one every time, so registering it again changes nothing.
            escalations.handle(request => held.get(request.sessionId)?.asks.put({ id: request.call, agent: request.agent, fn: request.fn, subject: request.subject })
                ?? Promise.resolve({ allow: false, always: false }))
            return escalations.decide(context, call)
        },

        /** The daemon is stopping. The agents are the agents domain's to stop; whoever follows one may come back. */
        dispose(): void {
            disposed = true
            rest()
            for (const conversation of held.values()) conversation.end("cut")
            held.clear()
        },
    }
}

/** What of a request says how an agent is started, and nothing of what else was asked. */
function startedWith({ agent, session, attachment, workspace, env, host, control }: Started): Started {
    return {
        agent: agent, session: session,
        ...(attachment !== undefined ? { attachment: attachment } : {}), ...(workspace !== undefined ? { workspace: workspace } : {}),
        ...(env ? { env: env } : {}), ...(host ? { host: host } : {}), ...(control ? { control: control } : {}),
    }
}

/** A picture as the agent sees it, called what the message calls it. */
function pictured(picture: Picture, index: number): AxonStimulusInput {
    return {
        type: "cognet:stimulus:visual" as const,
        data: { channel: CHANNEL, kind: "image" as const, caption: `[Image #${index + 1}]`, ref: picture },
    }
}

export type ConversationsT = ReturnType<typeof Conversations>
