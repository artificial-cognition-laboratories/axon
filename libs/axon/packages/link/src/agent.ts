import { err } from "@arcforge/err"
import type {
    AgentToSupervisor,
    AxonBlueprint,
    AxonEngineDriver,
    AxonEngineRawEvent,
    AxonTransformDriver,
    AxonCommitContext,
    AxonEngineRequest,
    AxonIngest,
    AxonSight,
    AxonStimulusEntry,
    AxonStimulusInput,
    ConverseCalls,
    ServeInput,
    SupervisorToAgent,
} from "@arcforge/types"
import { VERB } from "./supervisor"
import type { LinkChannels } from "./socket"

/**
 * The agent side of the link: what a confined agent serves, and how it reaches
 * the services it is not allowed to hold.
 */

export type AgentServices = {
    /** Deliver a stimulus and resolve when the wake it caused settles. */
    request(input: AxonStimulusEntry | { content?: string | string[]; stimuli?: AxonStimulusInput[]; channel?: string }): Promise<{ ok: boolean; interrupted?: boolean }>
    /** Execute code in the agent's scope — the console/devtools eval. */
    run(code: string): Promise<unknown>
    /** The agent's prompt surface: list, get one, render an entry. */
    prompts(request: { action: string; name?: string; entry?: unknown; props?: Record<string, unknown> }): Promise<unknown>
    /** Bind the agent's HTTP surface in its own process; reports the bound port. */
    serve(input: ServeInput): Promise<{ port: number }>
    /** Deliver a stimulus to the scheduler. Returns whether the brain admitted it. */
    stimulus(entry: AxonStimulusEntry): Promise<{ admitted: boolean }>
    /** Add a message to the wake already running — no reservation, no verdict. */
    ingest(input: AxonIngest): Promise<void>
    /** Take in one picture from a sense it was lent. */
    sense(input: AxonSight): Promise<void>
    /** Hot reload. */
    update(blueprint: AxonBlueprint): Promise<void>
    /** Abort the active wake. */
    interrupt(reason: "user" | "shutdown"): void
    /** Drain and exit. */
    shutdown(): Promise<void>
    /** Resolve once the supervisor has applied every commit made so far — `AgentToSupervisor.settle`. */
    settle(): Promise<void>
}

/**
 * The handlers an agent serves to its supervisor.
 *
 * Everything the outside can say to a running agent, and nothing else. Note
 * there is no `wake`: the supervisor emits a STIMULUS and the brain decides
 * whether to wake for it, which is the scheduler's own admission policy. A
 * `wake` verb would overrule that decision from outside the mind it belongs to.
 */
export function agentHandlers(services: AgentServices) {
    /**
     * A reply that means "the work is done" goes out only after the work's
     * commits have landed — on failure too, so the error's own events arrive
     * before the error does. `axon <agent> -p` prints off the commit stream
     * and stops the agent when `request` resolves; unsettled, it stopped it
     * with the answer still queued.
     *
     * `shutdown` is not settled here: the process exits right after its
     * reply, so the runtime settles before scheduling that exit itself.
     */
    async function settled<T>(work: Promise<T>): Promise<T> {
        try {
            return await work
        } finally {
            await services.settle()
        }
    }

    return {
        control: {
            async call(verb: string, arg: unknown): Promise<unknown> {
                switch (verb) {
                    case VERB.stimulus: return services.stimulus(arg as AxonStimulusEntry)
                    case VERB.ingest: return services.ingest(arg as AxonIngest)
                    case VERB.sense: return services.sense(arg as AxonSight)
                    case VERB.update: return settled(services.update(arg as AxonBlueprint))
                    case VERB.shutdown: return services.shutdown()
                    case VERB.request: return settled(services.request(arg as Parameters<AgentServices["request"]>[0]))
                    case VERB.run: return settled(services.run(arg as string))
                    case VERB.prompts: return services.prompts(arg as { action: string })
                    case VERB.serve: return services.serve(serveInput(arg))
                    default: throw err("LINK_NO_HANDLER", { detail: verb, context: { verb } })
                }
            },
            send(verb: string, arg: unknown): void {
                if (verb !== VERB.interrupt) throw err("LINK_NO_HANDLER", { detail: verb, context: { verb } })
                services.interrupt(arg as "user" | "shutdown")
            },
        },
        // The agent asks for inference and commits; it never serves them.
        data: {},
    }
}

/**
 * RemoteDriver — an `AxonEngineDriver` whose tokens arrive over the wire.
 *
 * This is the swap that keeps the credential out of the box, and it is
 * deliberately a DRIVER rather than a new seam. `AxonEngineDriver` is already
 * defined as "a dumb token pipe: messages in, raw deltas out — no AIR parsing,
 * no bus, no blocks", which is exactly what a wire is. So the Engine() manager
 * agent-side keeps owning AIR, retries, telemetry and the stall guard, and
 * cannot tell that the tokens crossed a process boundary to reach it.
 *
 * The agent names a ROLE. It never sees a model id, a provider, or a key —
 * the same indirection the kernel already used to keep cognition from learning
 * what is behind a role, now enforced by the boundary rather than by
 * convention.
 */
export function RemoteDriver(opts: {
    role: string
    supervisor: AgentToSupervisor
    /**
     * A fallback signal, for a caller that has one at construction.
     *
     * Almost nothing does — `Axon()` builds this as `role => RemoteDriver({
     * role, supervisor })`, long before any wake exists — which is exactly why
     * the REQUEST'S signal is what actually matters below.
     */
    signal?: AbortSignal
}): AxonEngineDriver {
    return {
        kind: "generate",
        async *stream(request: AxonEngineRequest): AsyncGenerator<AxonEngineRawEvent> {
            /**
             * The REQUEST's signal, not one captured at construction.
             *
             * `AxonEngineRequest.signal` is the contract — "engines must abort
             * in-flight work when fired" — and it carries the WAKE's
             * cancellation, minted per run. A driver built once at boot has no
             * wake to capture, so reading `opts.signal` handed every stream a
             * fresh controller that nobody ever aborted: interrupt reached the
             * scheduler, the scheduler aborted the wake, and the engine stream
             * carried on to completion regardless. The user saw the spinner
             * stop, the reply arrive anyway, and the interrupt marker appear
             * after it.
             *
             * The request's signal wins; `opts.signal` remains a fallback for
             * a caller that genuinely has one.
             */
            const signal = request.signal ?? opts.signal ?? new AbortController().signal
            yield* opts.supervisor.infer({ role: opts.role, request }, signal)
        },
    }
}

/**
 * RemoteTransform — an `AxonTransformDriver` whose work happens where the
 * engines are.
 *
 * The same swap RemoteDriver makes for generation: the agent's kernel keeps
 * tracing the call, and cannot tell that the image crossed a process to be
 * looked at. The wake's signal travels with the call, so an interrupted wake
 * stops waiting for a result it no longer wants.
 */
export function RemoteTransform(opts: { role: string; supervisor: AgentToSupervisor }): AxonTransformDriver {
    return {
        kind: "transform",
        transform(input: unknown, transformOpts) {
            return opts.supervisor.transform({ role: opts.role, input: input }, transformOpts?.signal ?? new AbortController().signal)
        },
    }
}

/**
 * RemoteConverse — conversations held where the engines are.
 *
 * Plain calls, each naming the conversation it is about: the model, its tools
 * and the policy over them are all on the other side, and nothing of a
 * conversation lives here to be lost. An interrupt of the agent reaches them
 * the same way.
 */
export function RemoteConverse(opts: { role: string; supervisor: AgentToSupervisor }): ConverseCalls {
    const call = (method: string, args: Readonly<Record<string, unknown>>, signal?: AbortSignal) =>
        opts.supervisor.converse({ role: opts.role, method: method, args: args }, signal ?? new AbortController().signal)
    return {
        call: call,
        interrupt: async () => { await call(INTERRUPT_ALL, {}) },
    }
}

/** Not one of `converse@1`'s methods: every conversation of the role, at once. */
export const INTERRUPT_ALL = "interrupt:all"

/**
 * The most commits one batch carries before it is sent without waiting for
 * the turn to end — a burst never builds an unbounded message.
 */
const BATCH_MOST = 512

/**
 * The supervisor, as the agent calls it.
 *
 * Commits are BATCHED: gathered for one turn of the event loop and sent as
 * one `commits` message, in order. A continuous mind commits dozens of
 * telemetry events a tick, and one link message each was a frame, an encode
 * and a decode apiece — the batch is one of each per tick. The order of the
 * log is untouched: every commit waits the same way, so none overtakes
 * another.
 */
export function supervisorProxy(channels: LinkChannels): AgentToSupervisor {
    let pending: Array<{ type: string; data: unknown; ctx?: AxonCommitContext }> = []
    let scheduled = false
    const flush = () => {
        scheduled = false
        if (pending.length === 0) return
        const batch = pending
        pending = []
        channels.data.send(VERB.commits, batch)
    }

    return {
        infer(call, signal) {
            return channels.data.stream<AxonEngineRawEvent>(VERB.infer, call, signal)
        },
        transform(call, signal) {
            return channels.data.call(VERB.transform, call, signal)
        },
        converse(call, signal) {
            return channels.data.call(VERB.converse, call, signal)
        },
        commit(type, data, ctx) {
            pending.push({ type: type as string, data: data, ...(ctx ? { ctx } : {}) })
            if (pending.length >= BATCH_MOST) flush()
            else if (!scheduled) {
                scheduled = true
                setImmediate(flush)
            }
        },
        async settle() {
            // The batch goes first, then a round trip behind it on the same
            // channel: the supervisor answers only after applying the batch.
            flush()
            await channels.data.call(VERB.settle, null)
        },
        escalate(call) {
            return channels.control.call<{ allow: boolean }>(VERB.escalate, call)
        },
    }
}

/** Type-level assurance that the served handlers cover the whole contract. */
export type AgentSide = SupervisorToAgent

/** The serve verb's argument, checked where it arrives rather than cast. */
function serveInput(arg: unknown): ServeInput {
    const input = arg as Partial<ServeInput> | null
    const valid = input !== null && typeof input === "object"
        && typeof input.port === "number" && Number.isInteger(input.port) && input.port >= 0
        && (input.host === "loopback" || input.host === "all")
        && (input.token === null || (typeof input.token === "string" && input.token.length >= 32))
    if (!valid) throw err("LINK_SERVE_INVALID", { detail: JSON.stringify(arg), context: { arg: arg } })
    return input as ServeInput
}
