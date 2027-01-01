import type { AxonEngineRawEvent, AxonEngineRequest } from "./engine"
import type { AxonRunResult } from "./kernel/abi"
import type { AxonBlueprint } from "./blueprint"
import type { AxonEventMap } from "./session/session"
import type { AxonCommitContext } from "./session/envelope"
import type { AxonStimulusEntry, AxonStimulusInput } from "./session/events/stdio/stimuli"
import type { EscalationCall } from "./policy"

/**
 * The supervisor ↔ agent wire.
 *
 * ── What the boundary is FOR ────────────────────────────────────────────────
 *
 * One confined process per agent: cognet, tools, scripts, routes and
 * model-emitted code all in one heap, bounded by an OS box (bwrap mount/pid/
 * net namespaces + cgroup limits). Everything in that box is agent-side code
 * at one trust level — distinct AUTHORSHIP (a registry cognet, an agent
 * author, the model) but identical AUTHORITY, all narrowed by the user's
 * profile ceiling.
 *
 * The supervisor holds what must never enter that box. The rule that decides
 * membership, and the only one worth remembering:
 *
 *   An asset whose loss is UNRECOVERABLE and whose stolen form is PORTABLE
 *   must never enter the untrusted process. Vend a capability to use it.
 *
 * A stolen file is one machine's data. A stolen provider key is a live
 * capability that works from anywhere, forever, until someone notices and
 * rotates it. That asymmetry is why `infer` streams across this wire instead
 * of the agent simply being handed a token: the agent can CAUSE inference, and
 * can never obtain, transfer, or outlive the credential that performs it.
 *
 * The same reasoning keeps the session log outside — an attacker who can
 * rewrite the audit trail has erased the evidence of everything else — and
 * keeps `escalate` outside, because a program able to reach the decider could
 * answer its own escalations.
 *
 * ── What is deliberately NOT here ───────────────────────────────────────────
 *
 * `store` and `knowledge` live INSIDE the box. They are the agent's own state;
 * the supervisor gains nothing by mediating a kv the agent owns, and their
 * stolen form is not portable. Keeping them in cuts four verbs.
 *
 * `run`, `scope` and the rest of KernelAbi are gone from the wire entirely.
 * They are the cognet talking to its own kernel, and after the reshuffle both
 * are in the same heap — putting them here would re-create, one layer out, the
 * boundary this exists to remove.
 *
 * ── Direction ───────────────────────────────────────────────────────────────
 *
 * The dominant direction INVERTS versus the capsule wire. That one carried
 * "run this code" host→guest, with a reverse channel bolted on. Here the guest
 * drives: inference, telemetry and escalation all flow agent→supervisor, and
 * that is the hot path.
 */

// ── supervisor → agent ───────────────────────────────────────────────────────

/**
 * Everything the outside can say to a running agent.
 *
 * Note there is NO `wake`. The outside emits a STIMULUS and the brain decides
 * whether to wake for it — that is the scheduler's own admission policy
 * (kernel/src/scheduler), which may legitimately drop a stimulus arriving
 * mid-wake. A `wake()` verb on the wire would steamroll that decision from
 * outside the mind it belongs to.
 */
export type SupervisorToAgent = {
    /**
     * Deliver a stimulus. Resolves on ADMISSION, never on completion.
     *
     * A continuous cognet is ticked by its own plugin and wakes whether or not
     * the last wake finished; resolving on completion here would serialise
     * that overlap and turn a mind under a clock into a queue. Admission is
     * the contract — see Scheduler's `reserve({ exclusive })`.
     */
    stimulus(entry: AxonStimulusEntry): Promise<{ admitted: boolean }>

    /**
     * Add a message to a wake that is ALREADY running.
     *
     * The third delivery verb, for the case the other two answer badly: a user
     * typing while the agent works. `stimulus` asks to START a conversation
     * and is refused mid-wake; `request` waits for the whole agent loop. This
     * is neither — the message joins the conversation in flight and the cognet
     * folds it into its next turn, because a loop re-reads the session log
     * every pass.
     *
     * No verdict comes back: the entry is durable either way, and a wake that
     * is not running gets started by the scheduler's own subscription. So a
     * caller racing the end of a wake never has to know which side it landed.
     */
    ingest(input: AxonIngest): Promise<void>

    /** Let it see one picture from a sense it was lent. Resolves once the picture is kept and the mind has it, or doesn't take it. */
    sense(input: AxonSight): Promise<void>

    /** Hot reload: a re-normalised blueprint replaces the live one. */
    update(blueprint: AxonBlueprint): Promise<void>

    /**
     * Abort the active wake.
     *
     * Out-of-band on the CONTROL channel, which is the reason there are two
     * channels at all: an interrupt must land WHILE inference is streaming,
     * and on one line-buffered pipe it would queue behind exactly the traffic
     * it exists to stop. The capsule papered over this by killing and
     * rebuilding its subprocess (a hard reset racing a 50ms timeout); a
     * separate channel removes the need.
     */
    interrupt(reason: "user" | "shutdown"): void

    /** Drain and exit. The supervisor SIGKILLs if this does not settle in time. */
    shutdown(): Promise<void>

    /**
     * Deliver a stimulus and wait for the wake it caused to SETTLE.
     *
     * The completion counterpart to `stimulus`, and the reason both exist.
     * `stimulus` answers "did the brain admit this" and returns immediately,
     * which is the only honest answer for a continuous cognet whose wakes
     * overlap. But an interactive caller — someone typing at a terminal — needs
     * to know when the reply is finished, and a UI that renders a spinner
     * forever because nothing said "done" is broken in a way that admission
     * cannot fix.
     *
     * Resolves on the wake's own bracket closing (`kernel:run:complete` /
     * `:failed` / `:interrupted`), which the agent already commits — so this
     * verb reads a signal that exists rather than inventing one.
     *
     * REFUSED for a continuous cognet: several wakes may be in flight, so
     * "the wake this stimulus caused" names nothing. Such a caller wants
     * `stimulus` and the commit stream.
     */
    request(input: AxonStimulusEntry | { content?: string | string[]; stimuli?: AxonStimulusInput[]; channel?: string }): Promise<{ ok: boolean; interrupted?: boolean }>

    /**
     * Bind the agent's HTTP surface, inside the box, and report the port.
     *
     * The AGENT owns its server: routes, middleware and plugins are agent
     * code, and the handler they compose lives in the agent's heap. A
     * supervisor-side proxy would have to re-implement HTTP semantics over
     * this channel — streaming responses most of all — to serve routes it
     * cannot see.
     *
     * Constrained the way any HTTP service is: by the auth middleware in
     * front of it, not by the absence of a socket.
     *
     * Walks forward from `port` when it is taken (Nuxt/Vite behaviour), so
     * the bound port comes BACK rather than being assumed — a caller
     * printing a URL must print the one that answers.
     *
     * Idempotent for the same terms: serving an already-served agent returns
     * the live port rather than binding a second socket. Different terms are
     * refused (AGENT_SERVE_CONFLICT). See ServeInput for `host` and `token`.
     */
    serve(input: ServeInput): Promise<{ port: number }>

    /**
     * Execute code in the agent's scope — the console/devtools eval.
     *
     * The same conversation a model-emitted `<typescript>` block gets: same
     * mediation, same policy, same span events. `origin: "host"` marks it as
     * a human's request rather than the model's, so the timeline can tell them
     * apart — a debugging eval that looked like cognition would corrupt the
     * record of what the agent decided on its own.
     *
     * A VERB rather than a stimulus, because it is not something the brain
     * decides about: nothing wakes, no wake admits it, and the caller wants
     * the value back.
     */
    run(code: string): Promise<AxonRunResult>

    /**
     * The agent's prompt surface — list, fetch one, render an entry.
     *
     * One verb with a discriminated action rather than three, for the same
     * reason `commit` is one verb: the supervisor's job is identical for each
     * and three near-identical round trips would be three places to keep in
     * step.
     */
    prompts(request: PromptRequest): Promise<unknown>
}

/** What a caller wants from the agent's prompt surface. */
export type PromptRequest =
    | { action: "list" }
    /**
     * Render a declared prompt. `props` are the prompt's own parameters —
     * a `.vue` prompt's `defineProps`, or a static one's (ignored) — carried
     * because a prompt WITH props is unrenderable without them, and the
     * caller that has them is on this side of the link.
     */
    | { action: "get"; name: string; props?: Record<string, unknown> }
    | { action: "render"; entry: unknown }

// ── agent → supervisor ───────────────────────────────────────────────────────

/**
 * One inference call, as it crosses the wire.
 *
 * The boundary lands on a seam that already existed: `AxonEngineDriver` is
 * documented as "a dumb token pipe: messages in, raw deltas out — no AIR
 * parsing, no bus, no blocks", while the Engine() MANAGER owns parsing,
 * retries, telemetry and the stall guard. The driver stays supervisor-side
 * because it holds the credential; the manager moves agent-side because it is
 * cognition-adjacent.
 *
 * So what crosses is `AxonEngineRawEvent` — three variants of {type, content}.
 * AIR never crosses. The supervisor never learns what the model sees, which is
 * what the kernel already claimed and only now becomes structurally true.
 */
export type InferCall = {
    /** Which declared ROLE to infer with. The agent never names a model or a key. */
    role: string
    request: AxonEngineRequest
}

/**
 * One transform call, as it crosses the wire: a role and its input, one
 * result back. The input and the result are as opaque here as they are to
 * the driver — an image in, a feature grid out — and like inference, the
 * agent names a ROLE and never learns what model filled it.
 */
export type TransformCall = {
    role: string
    input: unknown
}

/**
 * One call on a conversation the supervisor holds (see converse.ts): a role,
 * one of `converse@1`'s methods, and its arguments. What the model does in
 * the conversation is decided and performed on the supervisor's side; the
 * agent says things to it, and asks what has happened.
 */
export type ConverseCall = {
    role: string
    method: string
    args: Readonly<Record<string, unknown>>
}

export type AgentToSupervisor = {
    /**
     * Stream inference for one call. THE hot path.
     *
     * Back-pressures naturally: the agent consumes this as an async generator,
     * so a slow consumer fills the socket buffer and the supervisor stops
     * draining the driver. That only holds if the transport respects it —
     * which is why this is not a fire-and-forget write like `commit`.
     *
     * The idle-stall guard (`STREAM_IDLE_DEFAULT_MS`) stays with the MANAGER,
     * agent-side: it is the consumer, and it is the thing that must not hang.
     */
    infer(call: InferCall, signal: AbortSignal): AsyncGenerator<AxonEngineRawEvent>

    /**
     * One transform — features, masks, speech, depth — performed where the
     * engines are. On the data channel beside `infer`: it IS inference, and
     * a multi-megabyte result must not hold up an interrupt on control.
     */
    transform(call: TransformCall, signal: AbortSignal): Promise<unknown>

    /** One call on a conversation held where the engines are. `next` is held open until something happens. */
    converse(call: ConverseCall, signal: AbortSignal): Promise<unknown>

    /**
     * Append one event to the session log.
     *
     * ONE verb, not five. `output()`, `emit()`, `fault()`, `proc:*` and `fn:*`
     * are separate paths today that all end at `session.commit`; the
     * supervisor's job is identical for every one of them — append, then
     * forward to the bus. Collapsing them keeps the wire honest about what is
     * actually happening.
     *
     * FIRE-AND-FORGET but strictly ORDERED. It is the audit trail: two writers
     * interleaving would corrupt the record of what happened, so a single
     * writer per agent is an invariant of the transport, not an accident of it.
     *
     * The event NAMES are unchanged (`capsule:*` included) — Fleet folds the
     * flame graph and the process tree straight out of this stream, so keeping
     * the vocabulary keeps every existing surface working across the move.
     *
     * `ctx` carries the event's correlation ids across the seam, and is part
     * of this contract rather than of the payload. The agent's kernel mints a
     * spanId per engine call, and start/input/complete are correlated by
     * nothing else — so when this verb could only carry `(type, data)`, moving
     * agents into subprocesses silently un-correlated every span in the
     * system and the Engine view rendered empty for every session. Absent
     * means the committer had no context, never that the wire dropped it.
     */
    commit<K extends keyof AxonEventMap>(type: K, data: AxonEventMap[K], ctx?: AxonCommitContext): void

    /**
     * Resolve once the supervisor has applied — written and announced —
     * every commit made before this call.
     *
     * Commits are fire-and-forget on the DATA channel; a verb's reply rides
     * CONTROL. Nothing orders two sockets, so a reply that means "the work is
     * done" could overtake the work's own output — and a caller that stops
     * the agent on that reply loses the output. A completion reply settles
     * first. See `agentHandlers`.
     */
    settle(): Promise<void>

    /**
     * Ask a human about one call. Resolves with the verdict.
     *
     * Outside the box because a program that could reach the decider could
     * raise and answer its own escalations. Fails CLOSED on timeout — and
     * commits a record before it does: the mediator's remaining job after the
     * OS wall takes over is escalation and audit, so an unrecorded timeout is
     * a hole in its only function.
     */
    escalate(call: EscalationCall): Promise<{ allow: boolean }>
}

/**
 * The transport contract.
 *
 * TWO channels, because `interrupt` must not queue behind `infer`. Framed
 * datagrams (SOCK_SEQPACKET) rather than line-delimited JSON: each message is
 * atomic, so there is no partial-line buffering and no length-prefix parsing,
 * and the `undefined`→`null` replacer the JSONL wire needed has nothing to fix.
 */
export type AgentTransport = {
    /** Control: stimulus/update/interrupt/shutdown, escalate. Never blocked by inference. */
    control: "control"
    /** Data: the infer stream and the commit log. */
    data: "data"
}

/**
 * How an agent's HTTP surface is bound.
 *
 * `host` is a decision every caller makes, never a default: `all` puts the
 * agent on the network, and the local gate (no deployment key) is otherwise
 * open. `token`, when set, is required on every request as
 * `Authorization: Bearer <token>` — how a supervisor reaches an agent's
 * surface without anyone else on the box being able to.
 */
export type ServeInput = {
    port: number
    host: "loopback" | "all"
    token: string | null
}

/**
 * What a person says to a running mind, as ingest carries it: the words, the
 * surface they arrived on — which is also where a reply goes back — and what
 * was shown or played along with them.
 */
export type AxonIngest = { content: string | string[]; channel: string; stimuli?: AxonStimulusInput[] }

/** One picture from a sense lent to an agent, whole: the agent keeps the bytes with its session, and its mind gets a reference. */
export type AxonSight = {
    /** The stream it is part of: `/screen`. */
    channel: string
    mime: string
    /** The picture itself, in base64. */
    data: string
    /** When it was seen, ms. */
    sensed: number
}
