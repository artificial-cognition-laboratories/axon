import type { AxonEntry } from "../session/session"
import type { AxonOutputEvent } from "../session/events/stdio/output"
import type { AxonStimulusEntry } from "../session/events/stdio/stimuli"
import type { CognetEventMap } from "../session/events/cognet"
import type { AxonScope } from "../scope"
import type { CapsuleScope } from "../capsule-scope"
import type { Manifest, Presence } from "../body/body"

/**
 * The current kernel ABI contract version. Program definitions declare the
 * version they were built against; the kernel refuses loudly on mismatch.
 * Bump on any breaking change to KernelAbi or CognetWake — reluctantly,
 * like the syscall table it is.
 *
 * THE VERSIONED SURFACE IS MORE THAN THE FUNCTION SHAPES. A cognet is a
 * prebuilt bundle: it compiled against a snapshot of every payload type
 * this file references — AxonOutputEvent (output), CognetEventMap (emit), AxonEntry
 * (the wake wire). A breaking change to ANY of those is a breaking change to the
 * ABI and requires a version bump, even though no signature here moved —
 * otherwise a stale bundle loads cleanly under a matching version number
 * and misreads events at runtime. Nothing enforces this mechanically yet;
 * the rule is the enforcement. (Additive changes — new event types, new
 * optional fields — are compatible, like new syscalls.)
 */
export const KERNEL_ABI_VERSION = "12"

/**
 * The cognet's own store schema — EMPTY here by design. A cognet declares
 * its keys/values once via declaration merging (the same pattern Nuxt uses
 * for runtime config, Vue for ComponentCustomProperties):
 *
 *   // anywhere in the cognet's own sources
 *   declare global {
 *       interface CognetStoreSchema {
 *           checkpoint: { entries: unknown[]; seq: number }
 *       }
 *   }
 *
 * kernel.store.get/set are typed against keyof this interface, so a cognet
 * with no declaration has no callable kv (keyof {} is never) — declaring
 * the schema IS opting in. Each bundle compiles against its own
 * augmentation; nothing leaks between cognets.
 *
 * Declared GLOBAL (not module-scoped) deliberately: a cognet augments it
 * with a plain `declare global` block — module augmentation would force
 * every author to name this package's specifier, which is exactly the
 * kind of plumbing the ambient-globals authoring surface exists to hide.
 */
declare global {
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type
    interface CognetStoreSchema {}
}

/**
 * Private cognitive state + the episodic record, one door (kernel.store).
 *
 * Two rooms with two ownership regimes, deliberately asymmetric:
 * - `session` — the session's entry log, READ-ONLY. This is how a cognet
 *   reaches its own history (cold-boot rehydration, context rebuilds)
 *   without the runtime passing anything in at boot. Entries only — never
 *   kernel telemetry, never error machinery. There is no write verb here
 *   and never will be: the cognet's only writes to the world are
 *   kernel.output()/kernel.run(); a patchable record is a footgun by
 *   construction.
 * - the kv — the cognet's private consolidated state. One flat namespace
 *   per cognet (keyed by cognet name on disk); the kernel imposes NO
 *   lifetime taxonomy — a cognet that wants session-scoped keys prefixes
 *   with `session.id`.
 *   Doctrine: this is a CACHE over the log. Atomic per key,
 *   last-write-wins (it's the one writable surface concurrent instances
 *   of the same agent share), unreadable/stale state is discarded and
 *   rebuilt from `session` — deleting data/state/ is always safe.
 */
export type KernelStore = {
    session: {
        /** Which session this is. The same one when it is resumed: what a cognet keeps per session, it keeps under this. */
        readonly id: string
        /**
         * The session's entries so far, in seq order — the same envelopes
         * stimuli arrive as. `after` is a seq cursor: boot reads all and
         * remembers its high-water mark; steady-state never re-reads
         * history it already folded. Synchronous — this is the kernel's
         * live in-memory projection, not a disk read.
         */
        get(opts?: { after?: number }): readonly AxonEntry[]
    }

    /** Read one key. Null when absent (or unreadable — cache doctrine: rebuild, don't crash). */
    get<K extends keyof CognetStoreSchema>(key: K): Promise<CognetStoreSchema[K] | null>

    /** Write one key. Atomic (temp+rename); resolves when durable. */
    set<K extends keyof CognetStoreSchema>(key: K, value: CognetStoreSchema[K]): Promise<void>
}

/**
 * One catalogued item in the knowledge store.
 *
 * A NAME, never a path. The cognet addresses knowledge by a stable
 * identifier the author chose; where that lands on this machine is the
 * kernel's business and must stay invisible — the same rule `models`
 * states, for the same reason (a path is environmental, and a brain that
 * learned one stops being portable to a body that stores things
 * differently).
 *
 * `description` is author-supplied metadata, empty string when none —
 * never undefined, so a renderer never branches. It exists because the
 * catalogue's whole job is being cheap enough to hold ambiently: an LLM
 * brain renders name + description for everything it has and reads only
 * what the task needs. A brain that already knows its names ignores all
 * of it and calls read() directly, the way a controller ignores stream().
 */
export type KnowledgeEntry = {
    /** Stable identifier. Namespaced for module material, so two corpora cannot collide. */
    name: string
    /** Author-supplied summary. Empty when the entry declares none — never undefined. */
    description: string
    /** Bytes on disk — lets a cognet decide whether to read before it does. */
    size: number
    /**
     * Absolute path to the file.
     *
     * Present because knowledge is no longer one directory: a module's corpus
     * lives inside its own package, so a name cannot be joined to a root the
     * way `AXON_HOME/data/knowledge/<name>` once could. A cognet that wants
     * the model to open a file with ordinary fs tools has to render something
     * openable, and the alternative — teaching the model two path rules and
     * which entries follow which — is worse than handing it the answer.
     *
     * This is the same call `models` already makes: the kernel resolves, the
     * brain receives. What a cognet must not do is DERIVE a path from a
     * layout it assumed; reading one it was given is ordinary.
     */
    path: string
}

/**
 * The knowledge store — durable, human-readable, human-editable material
 * the brain consults and maintains. The long-term counterpart to
 * `store`'s private kv.
 *
 * Three things distinguish it from every other durable surface:
 *
 * - It is INPUT, not output. A session log records what the agent did; a
 *   knowledge entry is what someone (a human, a module, or the brain
 *   itself) decided is worth keeping. That is why it lives outside
 *   .agent/ and is published with the agent.
 * - It is NOT a cache. Unlike `store`, losing it is real data loss, so
 *   writes are atomic and a missing entry throws rather than returning
 *   null. If a brain was told an entry exists and it does not, something
 *   is wrong and silence would hide it.
 * - It is FORMAT-AGNOSTIC by refusal. The kernel hands over bytes and a
 *   name; what those bytes mean is the cognet's business, exactly as the
 *   weights behind `models` are. Markdown, JSON, CSV, a serialized graph —
 *   the store has no opinion and will never grow one.
 *
 * RETRIEVAL IS COGNITION AND LIVES IN THE COGNET. There is no semantic
 * search, no ranking, no embedding here and there must never be: choosing
 * how a mind recalls is a memory policy, which the kernel is forbidden
 * from holding (see the design rules on KernelAbi). `list`'s `match` is a
 * substring filter over catalogue metadata the caller supplies — the
 * kernel executes a predicate it is given, it never supplies one. A brain
 * that wants full-text search greps through run(); a brain that wants
 * embeddings builds them and keeps the index in `store`, where derived
 * state belongs.
 *
 * Writes are confined to the store root and enforced, not trusted — a
 * name that resolves outside it throws. The cognet gains one more mediated
 * door, never a filesystem.
 */
export type KernelKnowledge = {
    /**
     * The catalogue — every entry, name and description only, never content.
     *
     * Ordered by `name`, bytewise ascending. STATED rather than left to the
     * filesystem because an unspecified order is a ranking nobody declared
     * and every cognet silently inherits; a caller that wants a different
     * one sorts the result it was given.
     *
     * `match` is a case-insensitive substring test against name and
     * description. `limit` truncates AFTER ordering, so a capped render is
     * a stable prefix rather than an arbitrary sample.
     */
    list(opts?: { match?: string; limit?: number }): Promise<readonly KnowledgeEntry[]>

    /**
     * Read one entry's content, as UTF-8 text.
     *
     * Throws KNOWLEDGE_NOT_FOUND when absent. Deliberately not null-on-
     * missing: this is not a cache, and a brain reading something the
     * catalogue advertised has hit a real inconsistency that must be loud.
     */
    read(name: string): Promise<string>

    /**
     * Write one entry, creating or replacing it. Atomic (temp + rename) —
     * a kill mid-write leaves the previous content, never a torn file,
     * because unlike `store` this cannot be silently rebuilt.
     *
     * Parent directories are created as needed, so a brain organising its
     * own memory into folders needs no separate verb for it.
     */
    write(name: string, content: string): Promise<void>

    /**
     * Delete one entry. A no-op when already absent — removal is
     * idempotent, and a brain pruning its own memory should not have to
     * check first.
     */
    remove(name: string): Promise<void>
}

/**
 * Where one of the cognet's databases lives — handed to the database's
 * opener untouched.
 *
 * A union so each place carries exactly what reaching it needs. `sqlite` is
 * a file in the agent's data; `memory` holds nothing past the process;
 * `remote` is a service the brain reaches over the network.
 */
export type MemoryConnection =
    | { type: "memory" }
    | { type: "sqlite"; path: string }
    | { type: "remote"; url: string; token?: string }

/**
 * Long-term memory — the cognet's own databases. They are durable, and the
 * mind is the only thing that can read them.
 *
 * A peer of `store` and `knowledge`, under a third doctrine:
 * - `store`'s kv is a CACHE over the log: deleting it is always safe.
 * - `knowledge` is human-readable material, published with the agent.
 * - `memory` is what the mind has learned. It is not rebuildable from any
 *   log, so losing it is losing what was learned, and it is never published.
 *
 * The kernel says WHERE a database lives and nothing else. Its format, its
 * queries, and when it is read or written are memory policy, which belongs to
 * the cognet (see RETRIEVAL IS COGNITION, on KernelKnowledge). That is why
 * this hands over a connection rather than a database: the cognet bundles its
 * own engine and opens it there.
 */
export type KernelMemory = {
    /**
     * Where the database `name` lives, for this cognet. One name, one
     * database. A NAME, never a path: it is a single lowercase identifier,
     * and anything else throws MEMORY_NAME_INVALID.
     *
     * Synchronous and does no IO: it resolves a place. The opener creates it.
     */
    connect(name: string): MemoryConnection
}

/**
 * The outcome of one capsule run — success and failure are both ordinary
 * values here, never a rejection. `stdout` is every console.* call this
 * specific block made, in order, already joined into lines by the kernel —
 * a program that wants it folded into a committed result just reads it,
 * it never wires a console callback to build it itself.
 */
export type AxonRunResult = {
    ok: boolean
    /** The block's completion value when ok. Undefined on failure. */
    value?: unknown
    /** console.* output from this block, in order, one entry per call. */
    stdout: string[]
    /**
     * The top-level bindings this block declared — what a template rendered
     * from the same turn interpolates against. Empty on failure, and empty
     * for a block that declared nothing; never absent, so a caller never has
     * to distinguish "no scope" from "scope unavailable".
     */
    scope: CapsuleScope
    error?: { kind: "timeout" | "policy" | "interrupt" | "exception"; message: string }
    /**
     * Calls policy refused during this block. Empty for almost every run.
     *
     * A block with denials is NOT ok, even when its code ran to completion —
     * which is the whole reason this is on the result rather than only on the
     * bus. A refused `process.spawn()` returns a handle rather than throwing,
     * so nothing propagated: the block finished, `ok` was true, and the record
     * said a denied call had succeeded. Every surface reading that record
     * agreed, so a user saw a normal tool call and no indication their policy
     * had blocked anything.
     *
     * The block's `value` is KEPT alongside them. A script that made ten calls
     * and had one refused still did nine real things, and discarding that
     * output would trade one silent failure for another.
     */
    denials?: { fn: string; module: string; rule: string }[]
}

/**
 * The kernel ABI — the syscall table. Everything a program may touch.
 *
 * Hand-written contract (cross-package seam): programs are versioned
 * against this exactly like binaries against syscalls — the kernel evolves
 * freely as long as this shape holds.
 *
 * Design rules:
 * - There is no thread/session concept on this ABI at all. One cognet
 *   instance is always exactly one continuous stream — a program never
 *   addresses anything by id, the same way it never passes a session
 *   handle. Multiple independent conversations are multiple Axon()
 *   instances, a host-level (TUI) concern this ABI has no opinion on.
 *   A cognet's entire vocabulary for touching the world is exactly two
 *   verbs, output() and run(), both committed by the kernel on the
 *   cognet's behalf. It never reads or writes the log directly.
 * - output() vs run() is the one distinction that matters here: output() is
 *   a self-contained emission — the cognet already has the full content,
 *   nothing external can fail it, so it's unmediated at the call site
 *   (writing to your own stdout can't itself harm anything). run() is a
 *   mediated REQUEST — the cognet doesn't know the outcome until the
 *   capsule responds, so it's policy-gated and never rejects, returning a
 *   stable result the cognet reads to decide what to do next.
 * - The kernel has NO opinion on cognition: no grammar, no context assembly.
 *   It guards the user's base identity and reports the capsule's executable
 *   scope; the program alone decides how either enters model context.
 */
/** One use, as it stands: whether something fills it, and what that reports of itself. */
export type ServiceState = {
    available: boolean
    /** What the granted provider's `describe()` reports — null while unavailable. */
    describe: Readonly<Record<string, unknown>> | null
}

/**
 * The services a cognet uses, by the names it gave them in `uses:`.
 *
 * Addressed by name, never by provider: the cognet asks a use for a method of
 * its interface, and the agent — on its own side of the boundary — decides
 * what answers, what it costs and what it may reach. Nothing here names a
 * provider, a credential or a model.
 *
 * Every call carries its arguments as one object, keyed by the method's
 * parameter names — the same shape in every language. A session is addressed
 * by the id `open` answers with, and a handle by its own id, so every verb
 * here is a value in and a value out: what lets the same surface cross to a
 * Rust or Python system unchanged.
 */
export type KernelServices = {
    /** Every declared use, as it stands now. */
    state(): Readonly<Record<string, ServiceState>>
    /** A call: one answer. Throws SERVICE_UNAVAILABLE when nothing fills the use. */
    call(use: string, method: string, args: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<unknown>
    /** A stream: answers as they come, until it ends or `signal` stops it. */
    stream(use: string, method: string, args: Readonly<Record<string, unknown>>, signal?: AbortSignal): AsyncIterable<unknown>
    /** Opens a session; answers with its id. */
    open(use: string, method: string): Promise<string>
    /** One push into an open session, answered in order. */
    push(session: string, value: unknown): Promise<unknown>
    /** Starts a session again, as if just opened. */
    reset(session: string): Promise<void>
    /** Ends a session. */
    close(session: string): Promise<void>
    /** Lets go of a handle a provider keeps. */
    release(handle: string): Promise<void>
}

export type KernelAbi = {
    /**
     * Emit a fact to the world — text, audio, visual, or a declared field
     * reading. Unmediated: the kernel commits it durably to the session's
     * one log and forwards it live, but never refuses it — there is
     * nothing to refuse (see design rules above). Any redaction/filtering a
     * host wants happens downstream of the commit, on the delivery/render
     * path, never as a gate this call has to pass through.
     */
    output<K extends keyof AxonOutputEvent>(type: K, data: AxonOutputEvent[K]): Promise<void>

    /**
     * Execute code in the capsule — ring 3, policy-mediated. The only
     * syscall a tool call ever needs. Never rejects: success and failure are
     * both ordinary values on the returned result, not two different control
     * flows a program has to catch and re-discriminate (timeout vs abort vs
     * exception all collapse into one `error.kind`). Console output is
     * captured server-side and returned inline — no callback, because the
     * kernel already auto-wires the capsule's own event stream onto the bus
     * (untranslated, same as capsule:attach/detach); a program that wants to
     * fold stdout into its own committed result reads it off the result, it
     * never wires the plumbing itself. The kernel durably commits
     * cognet:action:typescript/cognet:action:result to the session's one log the
     * moment the capsule's own cmd:complete/cmd:failed lands — the same
     * pattern as capsule:attach/detach — never something cognet code writes.
     *
     * A single string runs one block; an array runs every block concurrently
     * (Promise.all-shaped) and returns results in the same order — the
     * common "await several tool calls to respond" case needs no manual
     * fan-out.
     */
    run(code: string): Promise<AxonRunResult>
    run(code: string[]): Promise<AxonRunResult[]>

    /**
     * The complete TypeScript scope implemented by the current capsule
     * incarnation. The kernel reports executable reality; the cognet decides
     * where and how that capability surface enters model context.
     */
    scope(): AxonScope

    /**
     * The body this agent wears, as the body described itself — its frames,
     * senses, controls and skills (`body/body.ts`) — or null while it wears
     * none. The kernel reports what the body said; the cognet decides what to
     * make of it. Read it whenever it matters: a body that changes (a limb
     * lost, a tool picked up) describes itself again, and this is always the
     * newest.
     */
    body(): Manifest | null

    /**
     * Whether the worn body is this mind's to move now: `embodied`, or
     * `held` — an emergency stop, a safe mode, a rover asleep — or
     * `overridden`, someone else driving it, each with why. Senses go on
     * either way; commands are not applied. Null while it wears none, or
     * before the body has said.
     */
    presence(): Exclude<Presence, { state: "detached" }> | null


    /**
     * The agent's base context, rendered — boot.md / boot.vue. Kernel-
     * mediated because it's the USER's identity contract, not program
     * strategy: a swapped brain decides where the base context sits in its
     * rendering, never what it says. Empty string when the agent declares
     * none — never undefined; the seam normalizes so callers never branch.
     */
    base(): Promise<string>

    /**
     * Cognet telemetry — fire-and-forget for the cognet, durable in the
     * machine: committed to the session's log and forwarded to the runtime
     * bus, flame-graph material. Typed against cognet:* ONLY: a cognet
     * narrates its own world but can never forge kernel machinery events.
     */
    emit<K extends keyof CognetEventMap>(type: K, data: CognetEventMap[K]): void

    /**
     * Report a format violation in the model's output — the model broke the
     * grammar this cognet gave it.
     *
     * Separate from emit() because the OUTCOME is not telemetry: the kernel
     * commits it as axon:system:message, so AIR renders it into the next
     * tick's <system> block and the model reads its own violation and
     * corrects. That is a system fact, and a cognet may not forge one
     * directly (see emit's typing) — so it describes the fault and the kernel
     * writes it.
     *
     * Why a cognet needs this at all: the runtime detects violations it can
     * see in the token stream (an unclosed block), but a cognet that renders
     * the model's output detects its own class of them — an interpolation
     * naming a binding the script never declared. Without this verb the only
     * way to make such a fault visible was to speak it as the agent's own
     * message, which puts a diagnostic in the agent's voice and shows the
     * user machinery they cannot act on.
     *
     * Deliberately NOT user-facing: hosts hide these (see the TUI's
     * isEntryVisible) so a violation is a retry the model performs, not an
     * error the user watches it make.
     */
    fault(input: { code: string; message: string; excerpt?: string }): Promise<void>

    /**
     * Private cognitive state + read-only episodic access — see KernelStore.
     * Persistence is a mediated resource like inference (stream) and
     * execution (run): the cognet declares intent, the kernel owns
     * mechanism (paths, atomicity, substrate — fs today, anything
     * tomorrow, invisible either way).
     */
    store: KernelStore

    /**
     * Long-term knowledge — durable, human-readable material the brain
     * consults and maintains. See KernelKnowledge for the doctrine.
     *
     * Mediated for the same reason `store` is: the cognet declares a name,
     * the kernel owns the path. It is a peer of store, not a replacement —
     * store is a private cache over the log, knowledge is shared input that
     * outlives every session and is published with the agent.
     */
    knowledge: KernelKnowledge

    /**
     * Long-term memory — where the cognet's own databases live. See
     * KernelMemory. Mediated like store and knowledge: the cognet names a
     * database, the kernel owns the place.
     */
    memory: KernelMemory

    /**
     * The services this cognet declared in `uses:` — each filled, or not, by
     * whatever the agent granted. See KernelServices.
     */
    services: KernelServices

    /**
     * Wake the brain — the mind's own rhythm, driven from inside it.
     *
     * THE BODY DOES NOT DRIVE THE BRAIN. This used to be `axon.tick()` on the
     * agent handle, so a plugin in the body decided how often the mind ran.
     * That is the body asserting a fact about cognition it cannot know: how
     * fast frames arrive is a property of a sensor, how often it is worth
     * thinking about them is a property of a mind. It also broke the swap
     * test — a body that drives a specific brain has to be rewritten when the
     * brain changes, which is exactly the coupling the split exists to
     * prevent. And it has no answer under composition: two sensors at 31Hz
     * and 60Hz cannot both be "the" tick rate.
     *
     * So the body only ever emits stimuli, and the brain decides when to
     * look. The brain declares its rate — `mode: { kind: "continuous", hz }`
     * in its own config — and the cognet host calls this at that rate. A
     * brain with an irregular rhythm can still call it from a plugin.
     *
     * Resolves with this wake's ordinal AS SOON AS IT IS ADMITTED — never
     * when it completes. A driver that awaited completion would serialise the
     * overlap that continuous mode exists to allow, turning `await tick()`
     * into skip-on-overlap by the back door.
     *
     * Not for an invocation cognet, which is woken by a stimulus arriving:
     * waking itself would be a second, contradictory trigger. A reactive one
     * is woken by the kernel for what arrives, and its host calls this for
     * what its own work brings back.
     *
     * Named `wake`, not `tick`, because that is what it does: it invokes the
     * loop. A tick is one ITERATION inside a wake — the counter `phase()`
     * telemetry stamps against (`cognet:tick:*`). Two scales, two words.
     */
    wake(): Promise<number>

    /**
     * A snapshot of the scheduler's clock. A function, not a live getter:
     * with wakes overlapping, the count moves between reads, and a value read
     * at a moment is honest where a live reference is not.
     */
    clock(): KernelClock

}

/**
 * What the brain can know about its own rhythm.
 *
 * Deliberately thin. `ticks` is what a multi-rate mind needs to schedule
 * itself against — "every fourth tick, do the slow thing" — and nothing more
 * has earned a place here yet.
 */
export type KernelClock = {
    /**
     * Wakes admitted since boot. Process-lifetime and monotonic.
     *
     * NOT the per-wake tick counter that `phase()` telemetry stamps against
     * (see Clock in @arcforge/cognet, which resets every wake). Two different
     * numbers at two scales: this counts how many times the brain has been
     * woken, that counts how far the current wake has got.
     */
    wakes: number
}

/**
 * What a wake delivers: a diff and a leash, nothing else. Wake-scoped
 * things arrive HERE, never on the ABI.
 *
 * There is deliberately NO push/delta channel: a temporally-extended
 * emission is expressed through output() itself using the chunking
 * standard (AxonChunk in stdio/shared.ts — correlated entries, closed by
 * final). Chunks are ordinary committed entries, so they reach every
 * observer through the commit pipeline like any other fact; the wire
 * carries entries only, and the cognet never addresses a caller.
 */
export type CognetWake = {
    /**
     * Stimuli committed since the last wake, in seq order. Narrowly typed
     * to stimulus:* only — the cognet's whole input contract, mirroring
     * output() being its whole unmediated write contract. It never has to
     * handle every entry family that exists, only what it can actually
     * receive.
     */
    stimuli: readonly AxonStimulusEntry[]
    /**
     * Kernel interrupt, for the cognet's OWN work.
     *
     * Everything the kernel mediates — run(), stream() — is cancelled by the
     * kernel itself, unconditionally: a wake's cancellation is not something
     * a program opts into, and threading a signal by hand meant one missing
     * argument made an operation unkillable. Those verbs take no signal at
     * all now.
     *
     * This is what remains: the loop's own units of work between those
     * calls — folding state, evaluating a stop condition, anything running
     * in cognet code. A JS function cannot be preempted, so honouring this
     * is cooperative and always will be. Check it between units and return.
     */
    signal: AbortSignal
    /**
     * The moment this wake stands for, epoch ms. The kernel never sets it: a
     * live wake is now. A replay sets the time it is replaying, so the mind's
     * clock, its systems' `now` and its world's write times, follow the
     * recording rather than the machine running it.
     */
    at?: number
    /**
     * The async systems whose runs land in this wake's tick, as they landed
     * when it ran live. The kernel never sets it. A replay running a
     * session tick for tick as it ran does: an async run lands when the
     * machine finishes it, which a replay on another machine, at another
     * speed, could not reproduce otherwise. Present, exactly these land —
     * waited for if still running — and every other settled run waits.
     */
    lands?: readonly string[]
}
