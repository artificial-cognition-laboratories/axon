import { randomUUID } from "node:crypto"
import { err, errorMap, isAxonError } from "@arcforge/err"
import { KernelWindow, type AgentTalk, type HeldRuntime, type RunInput, type Talking } from "@arcforge/platform/build/runtime"
import { isEntryEvent, isKernelEvent, SENSORY_EVENTS, type AxonEntry, type AxonKernelEvent, type AxonSessionEvent, type EngineCapability, type EngineSelection } from "@arcforge/types"
import type { AxonDaemonT } from "../client"
import type { Ask } from "./asks"
import type { EngineAsk } from "./engines"
import type { Described, Engines, FeedEvent, Frame, Standing } from "./frames"

type AttachedOpts = RunInput & { daemon: Pick<AxonDaemonT, "conversations"> }

/** How long to wait before each try at coming back. Past the last, the agent is given up on. */
const WAITS_MS = [100, 250, 500, 1_000, 2_000, 2_000, 5_000, 5_000]
/** Newest events remembered by number, to drop what is sent again after coming back. */
const REMEMBERED = 4_000

/** Nothing under way. */
const RESTING: Talking = { queued: [], busy: false, interrupted: false, turns: [], background: 0 }

/**
 * Attached — an agent the daemon runs, held here as if this process ran it: its log, its events, and
 * its verbs. Whoever else has it open sees the same. Cut off, it comes back and catches up by itself.
 *
 * Resolves once the agent is up and all of its log is here; a boot that fails is thrown.
 */
export async function Attached(opts: AttachedOpts): Promise<HeldRuntime> {
    const { daemon, session } = opts
    const attachment = randomUUID()
    const leaving = new AbortController()
    const over = Promise.withResolvers<void>()
    const up = Promise.withResolvers<void>()
    const record = Record()
    const mirror = Mirror({ ask: ask => daemon.conversations.engine({ session: session, ask: ask }), failed: failed })
    const questions = Questions({
        ask: (question, signal) => opts.ask({ id: question.id, call: question.id, agent: question.agent, sessionId: session, fn: question.fn, subject: question.subject }, signal),
        answer: (id, verdict) => daemon.conversations.answer({ session: session, id: id, ...verdict }),
    })
    const listeners = new Set<() => void>()
    let agent: Described | null = null
    let standing: Standing | null = null
    /** Its log is here, and what comes next is news. */
    let caughtUp = false
    /** The daemon is there. */
    let reached = true
    const wired = new Set<() => void>()

    void follow()
    await up.promise

    async function follow(): Promise<void> {
        try {
            for (let tries = 0; ; tries++) {
                try {
                    const { after } = record
                    const frames = daemon.conversations.attach({
                        agent: opts.root, session: session, attachment: attachment, following: "all",
                        host: { ...process.env } as Record<string, string>,
                        ...(opts.workspace !== undefined ? { workspace: opts.workspace } : {}),
                        ...(opts.env ? { env: opts.env as Record<string, string> } : {}),
                        ...(opts.control ? { control: opts.control } : {}),
                        ...(after !== undefined ? { after: after } : {}),
                    }, leaving.signal)
                    for await (const frame of frames) {
                        if (frame.kind === "closed") return
                        // Here, and so not a try that failed.
                        if (frame.kind === "live") { tries = 0; wire(true) }
                        take(frame)
                    }
                    if (leaving.signal.aborted) return
                } catch (cause) {
                    // Before it was ever up, whatever went wrong is the answer. After, only a cut is worth coming back from.
                    if (!caughtUp || !cut(cause)) throw cause
                }
                wire(false)
                if (tries >= WAITS_MS.length) return
                await Bun.sleep(WAITS_MS[tries]!)
                if (leaving.signal.aborted) return
            }
        } catch (cause) {
            up.reject(cause)
        } finally {
            up.reject(err("SESSION_NOT_RUNNING", { detail: "the agent stopped while it was being opened", context: { sessionId: session } }))
            questions.settle([])
            standing = standing && { ...standing, talk: RESTING, asks: [] }
            tellAll()
            over.resolve()
        }
    }

    function wire(now: boolean): void {
        if (reached === now) return
        reached = now
        for (const listener of [...wired]) listener()
    }

    function take(frame: Frame): void {
        switch (frame.kind) {
            case "progress": opts.onProgress?.(frame.progress); return
            case "timing": opts.onTiming?.(frame.timing); return
            case "ready": agent = frame.agent; return
            case "blueprint": if (agent) agent = { ...agent, blueprint: frame.blueprint }; return
            case "events": record.take(frame.events, caughtUp); return
            case "printed": record.tell("agent:printed", { type: "agent:printed", data: { text: frame.text } }); return
            case "standing":
                standing = frame.standing
                mirror.set(standing.engines)
                questions.settle(standing.asks)
                tellAll()
                // The first of these follows the log, and is the last thing needed.
                caughtUp = true
                up.resolve()
                return
            case "live": case "closed": case "beat": return
        }
    }

    function tellAll(): void {
        for (const listener of [...listeners]) listener()
    }

    /** What the daemon has said of it by now. `up` settled, so it has. */
    function described(): Described {
        if (!agent) throw err("SESSION_NOT_RUNNING", { context: { sessionId: session } })
        return agent
    }

    const talk: AgentTalk = {
        state: () => standing?.talk ?? RESTING,
        onChange(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
        say: message => daemon.conversations.tell({ session: session, message: message }),
        script: (name, args) => daemon.conversations.script({ session: session, name: name, args: args }),
        interrupt() {
            if (!talk.state().busy) return false
            interrupt()
            return true
        },
        background: () => daemon.conversations.background(session),
    }

    function interrupt(): void {
        daemon.conversations.interrupt(session).catch(failed)
    }

    /** Something asked of it without waiting did not reach it. Told as its own failures are, and in nobody's log. */
    function failed(cause: unknown): void {
        record.tell("axon:error", { type: "axon:error", time: { ms: Date.now(), seq: record.after ?? 0 }, data: { error: cause } })
    }

    return {
        kind: "linked",
        sessionId: session,
        get blueprint() { return described().blueprint },
        get pid() { return described().pid },
        get tier() { return described().tier },
        session: {
            id: session,
            log: record.log,
            kernelLog: record.kernel.log,
            entries: record.entries,
            get kernelFloor() { return Math.max(record.kernel.floor, described().kernelFloor) },
            commit: ((type: string, data: unknown) => daemon.conversations.commit({ session: session, type: type, data: data })) as HeldRuntime["session"]["commit"],
        },
        bus: record.bus,
        ...(mirror.selection() ? { engines: mirror.selection()! } : {}),
        link: {
            // One turn at a time, whoever asks: the daemon's queue starts it, and settles nothing but its beginning.
            request: () => Promise.reject(err("NOT_WIRED", { detail: "this agent is spoken to through its queue" })),
            ingest: () => Promise.reject(err("NOT_WIRED", { detail: "this agent is spoken to through its queue" })),
            sense: () => Promise.reject(err("NOT_WIRED", { detail: "this agent is shown things through what is shared with it" })),
            interrupt: interrupt,
            run: code => daemon.conversations.run({ session: session, code: code }),
            prompts: request => daemon.conversations.prompts({ session: session, request: request }),
            serve: on => daemon.conversations.serve({ session: session, on: on }),
        },
        get workspace() { return described().workspace },
        talk: talk,
        wire: {
            get up() { return reached },
            onChange(listener) { wired.add(listener); return () => { wired.delete(listener) } },
        },
        ended: over.promise,
        background: () => talk.background(),
        async reload() {
            const blueprint = await daemon.conversations.reload(session)
            agent = { ...described(), blueprint: blueprint }
        },
        async shutdown() {
            await daemon.conversations.close(session)
            leaving.abort()
        },
        async leave(how) {
            try {
                if (how === "quit") await daemon.conversations.leave({ session: session, attachment: attachment })
            } finally {
                leaving.abort()
            }
        },
    }
}

/** Whether a stream was cut, rather than refused: worth trying again. */
function cut(cause: unknown): boolean {
    return isAxonError(cause) && (cause.code === errorMap.DAEMON_CONNECTION_LOST.code || cause.code === errorMap.DAEMON_NOT_RUNNING.code)
}

/** An agent's log as it arrives, and what listens to it. */
function Record() {
    const log: AxonSessionEvent[] = []
    const entries: AxonEntry[] = []
    const kernel = KernelWindow()
    const handlers = new Set<(type: string, event: unknown) => void>()
    let seen = new Set<number>()
    let after: number | undefined

    function tell(type: string, event: unknown): void {
        for (const handler of [...handlers]) handler(type, event)
    }

    /** False for one already here. Remembered in two halves, so forgetting is dropping one. */
    let older = new Set<number>()
    function fresh(seq: number): boolean {
        if (seen.has(seq) || older.has(seq)) return false
        if (seen.size >= REMEMBERED) { older = seen; seen = new Set() }
        seen.add(seq)
        return true
    }

    return {
        log: log as readonly AxonSessionEvent[],
        entries: entries as readonly AxonEntry[],
        kernel: kernel,
        /** The newest event here. */
        get after(): number | undefined { return after },
        tell: tell,
        bus: {
            onAny(handler: (type: string, event: unknown) => void): () => void {
                handlers.add(handler)
                return () => { handlers.delete(handler) }
            },
        },
        take(events: readonly FeedEvent[], news: boolean): void {
            for (const event of events) {
                if (!fresh(event.time.seq)) continue
                after = Math.max(after ?? -1, event.time.seq)
                // Sensations are let be heard, and never held: the log on this side mirrors the one there.
                if (!SENSORY_EVENTS.has(event.type)) {
                    if (isEntryEvent(event.type)) entries.push(event as unknown as AxonEntry)
                    else if (isKernelEvent(event.type)) kernel.keep(event as unknown as AxonKernelEvent)
                    else log.push(event as unknown as AxonSessionEvent)
                }
                if (news) tell(event.type, event)
            }
        },
    }
}

/** What an agent thinks with, read here at once and changed there. */
function Mirror(opts: { ask(ask: EngineAsk): Promise<{ answer: EngineCapability | readonly EngineCapability[] | null; engines: Engines | null }>; failed(cause: unknown): void }) {
    let engines: Engines | null = null

    async function ask(asked: EngineAsk) {
        const { answer, engines: now } = await opts.ask(asked)
        engines = now
        return answer
    }

    const selection: EngineSelection = {
        get primary() { return engines?.primary ?? null },
        get effort() { return engines?.effort ?? null },
        has: role => engines?.bindings[role] !== undefined,
        get(role) {
            const binding = engines?.bindings[role]
            if (!binding) throw err("MODEL_UNAVAILABLE", { detail: `nothing fills ${role}`, context: { role: role } })
            return { binding: binding }
        },
        async refresh(provider) { await ask({ do: "refresh", provider: provider }) },
        async select(model) { return await ask({ do: "select", model: model }) as EngineCapability | null },
        async withhold(model) { await ask({ do: "withhold", model: model }) },
        async choices() {
            const answer = await ask({ do: "choices" })
            if (!Array.isArray(answer)) throw err("DAEMON_ANSWER_MALFORMED", { detail: `asked for the models it can choose from, and was answered ${answer === null ? "nothing" : "one model"}` })
            return answer
        },
        think(effort) {
            if (engines) engines = { ...engines, effort: effort }
            // What it settled on comes back with where things stand.
            void ask({ do: "think", effort: effort }).catch(opts.failed)
        },
    }

    return {
        set(now: Engines | null): void { engines = now },
        /** Null for an agent with no model to choose. */
        selection: (): EngineSelection | null => engines ? selection : null,
    }
}

/** The approvals it waits on, each put to the person here until someone, somewhere, answers. */
function Questions(opts: {
    ask(question: Ask, signal: AbortSignal): ReturnType<RunInput["ask"]>
    answer(id: string, verdict: { allow: boolean; always: boolean }): Promise<boolean>
}) {
    const asked = new Map<string, AbortController>()

    async function put(question: Ask, gone: AbortController): Promise<void> {
        const verdict = await opts.ask(question, gone.signal)
        // Nobody to ask here: someone else may have it open.
        if (verdict && !gone.signal.aborted) await opts.answer(question.id, verdict)
    }

    return {
        settle(waiting: readonly Ask[]): void {
            for (const [id, gone] of asked) {
                if (waiting.some(question => question.id === id)) continue
                asked.delete(id)
                gone.abort()
            }
            for (const question of waiting) {
                if (asked.has(question.id)) continue
                const gone = new AbortController()
                asked.set(question.id, gone)
                // An answer that could not be delivered is asked again when this comes back.
                put(question, gone).catch(() => { asked.delete(question.id) })
            }
        },
    }
}

