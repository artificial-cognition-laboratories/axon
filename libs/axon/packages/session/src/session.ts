import { err, errScope } from "@arcforge/err"
import { isBuildEvent, isEntryEvent, isKernelEvent, SENSORY_EVENTS, STIMULUS_TRANSIENT_EVENTS, TELEMETRY_EVENTS } from "@arcforge/types"
import type {
    AxonBlueprint,
    AxonEntry,
    AxonEntryEvent,
    AxonCommitContext,
    AxonEventMap,
    AxonKernelEvent,
    AxonSessionEvent,
    AxonStimulusEntry,
    AxonStimulusEvent,
    AxonStimulusType,
} from "@arcforge/types"
import type { AxonSpanName } from "@arcforge/types"
import { home } from "./home"
import { Media } from "./media"
import { SensoryRing } from "./sensory"
import { Retention } from "./retention"
import { TelemetryRing } from "./telemetry"
import path from "node:path"

/**
 * The only thing a session needs from an event bus: somewhere to announce what
 * it just committed. Declared structurally rather than imported so the session
 * package doesn't depend on a bus implementation — anything with forward()
 * satisfies it, and the real AxonBusT does.
 */
export type SessionBus = {
    forward(event: { type: string }): Promise<void>
}

type AxonSessionOpts = {
    blueprint: AxonBlueprint
    bus: SessionBus
    /**
     * Whether this session owns the file on disk. Default true.
     *
     * FALSE for a confined agent's own session. The agent commits, announces
     * on its bus, and the supervisor — which holds the durable record —
     * writes it. If the agent ALSO wrote, the same entry landed twice: two
     * `AxonSession`s over one path, each with its own seq counter, so the log
     * carried interleaved streams whose sequence numbers ran backwards
     * (…49, 20, 51, 21…). That breaks the one invariant this file's Writer
     * exists to hold — that line order IS the session's total order — and
     * doubles every consumer that counts entries.
     *
     * The in-memory projections (`log`, `entries`, `kernelLog`) are
     * unaffected: the agent still needs to read its own conversation back.
     * Only the append is suppressed.
     */
    persist?: boolean
}

/**
 * Correlation a caller may attach to a commit — everything else is stamped
 * here. Aliased to the shared type: it crosses the supervisor link now, so one
 * definition has to serve both the writer and the wire.
 */
type CommitContext = AxonCommitContext

// ── Writer ────────────────────────────────────────────────────────────────────

/**
 * Serialized fs appender: one queue per session, so disk order is commit
 * order — the one file's line order IS the session's total order.
 * push() resolves when THIS append is durable and rethrows its failure at
 * the caller; a failed append never breaks the chain for later commits.
 */
function Writer(persist = true) {
    let tail: Promise<void> = Promise.resolve()

    return {
        push(job: () => Promise<void>): Promise<void> {
            // A non-persisting session runs the whole pipeline — envelope,
            // seq, in-memory projections, bus announce — and drops only the
            // APPEND. Gated here rather than at each call site because there
            // are four of them and a fifth added later would silently start
            // writing again, which is precisely how two writers ended up on
            // one file.
            if (!persist) return Promise.resolve()

            const done = tail.then(job)
            tail = done.catch(() => {}) // chain survives; the caller still sees the rejection
            return done
        },
        /** wait for every queued append to land */
        drain(): Promise<void> {
            return tail
        },
    }
}

/** Kernel telemetry events held in memory for catching up — about fifteen seconds of a continuous mind at 20Hz. */
const KERNEL_WINDOW = 20_000
/** How far past the window it grows before trimming back. */
const KERNEL_SLACK = 2_000
/**
 * The most memory the window's events may hold, by estimate.
 *
 * A count alone bounds nothing: an event that carries a field is thousands
 * of times the size of one that carries a duration. Twenty thousand of
 * Terry's events held about 140MB (measured 2026-10-02), in the agent and
 * again in its supervisor. A mind that writes fields keeps a shorter window —
 * seconds, which is what a reader catching up asks for — and `kernelFloor`
 * says so.
 */
const KERNEL_BYTES = 48 * 1024 * 1024
/** How far past that it grows before trimming back. */
const KERNEL_BYTES_SLACK = 8 * 1024 * 1024

/** drain() must never hang shutdown indefinitely — race it against a hard ceiling. */
const DRAIN_TIMEOUT_MS = 5_000

async function drainWithTimeout(writer: ReturnType<typeof Writer>, label: string): Promise<void> {
    let timer: ReturnType<typeof setTimeout>
    const timeout = new Promise<void>(resolve => {
        timer = setTimeout(() => {
            console.error(`session: ${label} drain exceeded ${DRAIN_TIMEOUT_MS}ms — proceeding without waiting further`)
            resolve()
        }, DRAIN_TIMEOUT_MS)
    })
    try {
        await Promise.race([writer.drain(), timeout])
    } finally {
        clearTimeout(timer!)
    }
}

/**
 * Background error telemetry: bounded, best-effort, lossy under pressure.
 * Every AxonError thrown anywhere in the process lands here via the error
 * sink — that can happen far faster than disk append completes, so this
 * queue caps in-flight depth and drops the oldest pending write rather than
 * growing the tail chain forever. Losing an old error record under sustained
 * error pressure is an acceptable tradeoff; hanging shutdown for minutes is not.
 */
const ERROR_QUEUE_MAX = 200

function ErrorQueue(persist = true) {
    const writer = Writer(persist)
    let depth = 0

    return {
        push(job: () => Promise<void>): void {
            if (depth >= ERROR_QUEUE_MAX) return // drop: queue saturated, disk can't keep up
            depth++
            void writer.push(job).finally(() => { depth-- })
        },
        drain(): Promise<void> {
            return drainWithTimeout(writer, "error queue")
        },
    }
}

// ── Stimuli ──────────────────────────────────────────────────────────────────

/**
 * The stimuli buffer — NOT the entry log. This is an ephemeral delivery
 * queue answering "what's new since the scheduler last checked", the way a
 * process's stdin fd is not the same object as the audit log recording that
 * data arrived. drain() only ever touches this queue.
 *
 * Whether a stimulus ALSO reaches the durable record depends on its kind
 * (STIMULUS_TRANSIENT_EVENTS): text and field readings are sparse and worth
 * remembering, audio and visual frames are a live sensor's firehose and are
 * delivered only. Either way this queue behaves identically — a cognet
 * cannot tell which kind it received, and should not need to.
 *
 * One queue, not keyed — one cognet instance is always exactly one
 * continuous stream, so there is nothing to address by id.
 *
 * Delete-on-consumption by design: once handed to a wake, an entry is gone
 * from the queue. A cognet that wants to keep it must carry it into its own
 * derived state during that wake — the queue gives no second chance, same
 * as a brain doesn't get to re-fetch a sensation after the moment passes.
 */
function Stimuli() {
    let queue: AxonStimulusEntry[] = []

    return {
        /** @internal called only from ingest() below, after the entry commit lands */
        _push(entry: AxonStimulusEntry): void {
            queue.push(entry)
        },

        /** everything queued since the last drain, in order — clears the queue */
        drain(): AxonStimulusEntry[] {
            if (queue.length === 0) return []
            const drained = queue
            queue = []
            return drained
        },
    }
}

// ── SessionState ──────────────────────────────────────────────────────────────

type SessionStateOpts = {
    sessionId: string
    agentId: string
    /** resolved absolute path — blueprint.paths.root + blueprint.paths.data */
    root: string
    bus: SessionBus
    /** Whether this session appends to the file. See AxonSessionOpts.persist. */
    persist?: boolean
}

/**
 * One loaded session: the in-memory projection of one session file.
 *
 * Disk is ONE file (<root>/sessions/<id>.jsonl, one total order); the three
 * in-memory views (log / kernelLog / entries) are read projections
 * classified from each event's type namespace on the way through — never a
 * storage fact. Load = read the file once, classify each line into its
 * view, restore the seq high-water mark. Eager hydration is deliberate:
 * seq is the authoritative per-session ordering and must account for every
 * existing event before the first new commit.
 *
 * All writes go through one pipeline: stamp envelope → cache in the right
 * view → durable append via Writer → bus.forward. Observers only ever see
 * events that are already on disk.
 */
async function SessionState(opts: SessionStateOpts) {
    const persist = opts.persist !== false
    const writer = Writer(persist)
    const errorQueue = ErrorQueue(persist)
    const reportedErrors = new WeakSet<object>()
    const stimuli = Stimuli()
    // The bounded window for dense sense streams — see sensory.ts. Its own
    // write chain, deliberately not the log's Writer: a 30Hz sensor must
    // never be able to delay a durable commit, and the two orderings are
    // independent (one file per tier, `seq` correlates them).
    //
    // A NON-PERSISTING session keeps no window either. It is a projection of
    // a record the supervisor owns, and the supervisor receives every event it
    // announces — so a projection that also wrote the ring would put each
    // sensation on disk twice, into the same segment files.
    const sensory = SensoryRing({ root: opts.root, sessionId: opts.sessionId, ...(persist ? {} : { maxBytes: 0 }) })
    // The bytes sensory events refer to — see media.ts. Kept by whichever
    // process holds the producer, persisting or not: an event is relayed to
    // the session that owns the record, but the bytes it names are written
    // once, here, and never cross the link.
    const media = Media({ root: opts.root, sessionId: opts.sessionId })
    // The mind's high-rate narration — see TELEMETRY_EVENTS. Same ownership
    // rule as the sensory ring: only the session that owns the file writes.
    const telemetry = TelemetryRing({
        root: opts.root,
        sessionId: opts.sessionId,
        ...(persist ? {} : { maxBytes: 0 }),
        failed: cause => commitError({ error: err("TELEMETRY_WRITE_FAILED", { cause: cause }) }),
    })
    const log: AxonSessionEvent[] = []
    /**
     * The newest kernel telemetry, held for readers catching up (a debugger
     * attaching, `since=` queries) — a WINDOW, not the session. A continuous
     * mind commits over a thousand of these a second; holding every one was
     * millions of objects an hour in every process with the session open.
     * The log on disk is the whole record; `kernelFloor` says where the
     * window begins, so a reader asking for older events knows it got less.
     */
    const kernelLog: AxonKernelEvent[] = []
    /** What each held event weighs, beside it. */
    const kernelWeights: number[] = []
    let kernelBytes = 0
    let kernelFloor = 0
    function keep(event: AxonKernelEvent): void {
        const weight = weigh(event.data)
        kernelLog.push(event)
        kernelWeights.push(weight)
        kernelBytes += weight
        // Trimmed in chunks, not per event: one splice per few thousand
        // commits, or per few megabytes. The newest event always stays.
        if (kernelLog.length <= KERNEL_WINDOW + KERNEL_SLACK && kernelBytes <= KERNEL_BYTES + KERNEL_BYTES_SLACK) return
        let drop = Math.max(0, kernelLog.length - KERNEL_WINDOW)
        let dropped = 0
        for (let index = 0; index < drop; index++) dropped += kernelWeights[index]!
        while (kernelBytes - dropped > KERNEL_BYTES && drop < kernelLog.length - 1) dropped += kernelWeights[drop++]!
        kernelLog.splice(0, drop)
        kernelWeights.splice(0, drop)
        kernelBytes -= dropped
        kernelFloor = kernelLog[0]!.time.seq
    }
    const entries: AxonEntry[] = []
    let seq = 0

    // ── envelope stamping — the one place id/time/context are minted ────────

    /**
     * The envelope carries what VARIES, and nothing else.
     *
     * Measured on a real 30Hz session (1M events, 302MB): the data payload
     * was 20% of the file and the envelope 80%. Two fields accounted for
     * most of it — `agentId` and `sessionId`, stamped on every line and
     * CONSTANT for the whole file (36%), and a per-event uuid (14%).
     *
     * Both are now gone from the line. The two constants are written once,
     * in the file's header (see home.data.sessions.open), and the uuid is
     * replaced by `time.seq`, which was already the authoritative total
     * order: verified unique and monotonic across 300k consecutive events,
     * and nothing in the runtime ever read `id` back. An identifier that
     * duplicates an existing key is 8.8MB of ceremony.
     *
     * `seq` is therefore the event's identity as well as its order, which
     * is the honest shape — a session log is a sequence, and a sequence
     * numbers its members.
     */
    function envelope(type: string, data: unknown, ctx?: CommitContext) {
        return {
            type,
            time: { ms: Date.now(), seq: seq++ },
            // Only correlation ids that actually vary per event survive
            // here. An event with neither carries no context key at all.
            ...(ctx?.runId || ctx?.spanId || ctx?.origin !== undefined
                ? {
                    context: {
                        ...(ctx.runId ? { runId: ctx.runId } : {}),
                        ...(ctx.spanId ? { spanId: ctx.spanId } : {}),
                        ...(ctx.origin !== undefined ? { origin: ctx.origin } : {}),
                    },
                }
                : {}),
            data,
        }
    }

    // ── the write pipeline ───────────────────────────────────────────────────

    /**
     * The sensory tier: a bounded window on disk, plus the live announce.
     * Dense media never reaches the log, from ANY path.
     *
     * The rule used to live only in `ingest()`, and the log has three doors.
     * An agent in a subprocess relays every event it announces to its
     * supervisor, which receives them through `commit()` — so each frame went
     * to the child's ring AND the supervisor's log, and a camera-fed agent
     * wrote 7GB of base64 in an hour. Enforced here, where every door leads,
     * no relay can route around it.
     *
     * Not cached in memory either: the in-memory views mirror the log, and a
     * frame held there would be the same leak moved from disk to RAM.
     *
     * The ring write is not awaited against the caller — a wake must never
     * wait on the debugger's window. A failure is reported, never swallowed:
     * an unwritable ring is a real fault, and a silently empty window is the
     * kind of lie that costs an hour when you finally need it.
     */
    async function retainSensory(event: unknown, type: string): Promise<void> {
        sensory.record(event).catch((cause: unknown) => {
            commitError({ error: err("SENSORY_WRITE_FAILED", { cause, context: { type } }) })
        })
        await opts.bus.forward(event as { type: string })
    }

    /**
     * Session-level commit: stamp → cache → durable → announce. Disk is one
     * file regardless; the type's own namespace only decides which in-memory
     * view caches it (kernel telemetry vs runtime/continuity facts).
     */
    async function commit<K extends keyof AxonEventMap>(
        type: K,
        data: AxonEventMap[K],
        ctx?: CommitContext,
    ): Promise<AxonSessionEvent | AxonKernelEvent> {
        const event = envelope(type, data, ctx)
        if (SENSORY_EVENTS.has(type as string)) {
            await retainSensory(event, type as string)
            return event as AxonSessionEvent
        }

        if (TELEMETRY_EVENTS.has(type as string)) {
            // Held in the window and announced like any kernel event; kept
            // on disk by the ring, never the log.
            keep(event as AxonKernelEvent)
            telemetry.record(event)
            await opts.bus.forward(event as AxonSessionEvent)
            return event as AxonKernelEvent
        }

        if (isKernelEvent(type as string)) keep(event as AxonKernelEvent)
        else log.push(event as AxonSessionEvent)

        await writer.push(() => home.data.sessions.append(opts.root, opts.sessionId, event))
        await opts.bus.forward(event as AxonSessionEvent)
        return event as AxonSessionEvent | AxonKernelEvent
    }

    /**
     * Background error telemetry: stamps and caches synchronously (so `log`
     * reflects the error immediately) but queues the disk append on the
     * bounded error queue, not the ordered writer — a burst of errors must
     * never make the session's own commit chain (and thus shutdown) grow
     * without limit.
     */
    function commitError(data: AxonEventMap["axon:error"]): void {
        if (typeof data.error === "object" && data.error !== null) {
            if (reportedErrors.has(data.error)) return
            reportedErrors.add(data.error)
        }
        const event = envelope("axon:error", data) as AxonSessionEvent
        log.push(event)
        errorQueue.push(() => home.data.sessions.append(opts.root, opts.sessionId, event))
        opts.bus.forward(event).catch(() => {}) // best-effort announce; never blocks the throw site
    }

    /**
     * Entry-log commit: same pipeline, the one entry log file + in-memory
     * cache.
     *
     * Generic in K so the payload is checked against the SPECIFIC entry
     * type, not the union of all of them. A non-generic signature
     * (`type: keyof AxonEntryEvent, data: AxonEntryEvent[keyof ...]`)
     * collapses to a union that accepts any member's payload for any
     * member's type — which let a malformed entry (a visual output with
     * only `content`, no `ref`) type-check and reach disk.
     */
    async function commitEntry<K extends keyof AxonEntryEvent>(
        type: K,
        data: AxonEntryEvent[K],
        ctx?: CommitContext,
    ): Promise<AxonEntry> {
        const entry = envelope(type, data, ctx) as AxonEntry
        if (SENSORY_EVENTS.has(type as string)) {
            await retainSensory(entry, type as string)
            return entry
        }
        entries.push(entry)
        await writer.push(() => home.data.sessions.append(opts.root, opts.sessionId, entry))
        await opts.bus.forward(entry)
        return entry
    }

    /**
     * Ingest a stimulus: commits it to the entry log (durable, permanent
     * record — identical to any other entry commit) and, in the same call,
     * queues it on the scheduler's delivery buffer. Many trusted producers
     * call this (capsule tools, plugins, a future AxonHandle surface); the
     * scheduler is the buffer's one drainer.
     */
    async function ingest<K extends AxonStimulusType>(
        type: K,
        data: AxonStimulusEvent[K],
        ctx?: CommitContext,
    ): Promise<AxonEntry> {
        // A transient stimulus is STAMPED and ANNOUNCED but never written: it
        // gets a real envelope (id, seq, context) so the cognet receives an
        // entry indistinguishable from any other, it reaches live observers
        // over the bus, and the log never sees it. See
        // STIMULUS_TRANSIENT_EVENTS for why durability belongs to the kind.
        //
        // DURABILITY AND OBSERVABILITY ARE DIFFERENT QUESTIONS. "Do not keep
        // this forever" is a statement about the record; "do not let anyone
        // watch this happen" is a statement about the present, and the two
        // were previously answered by one branch. That made a live sensor
        // invisible to devtools by construction: a voice agent's entire input
        // half could not be observed, which is precisely the half you need
        // when its hearing is what is broken.
        //
        // Forwarding costs nothing when nobody is attached — the bus drops
        // events with no subscribers — so the firehose argument that governs
        // the disk append does not govern this. Bytes still never touch the
        // log, which is the invariant that actually matters.
        //
        // Note the seq is still consumed. The stimulus is a real event that
        // really happened, and skipping the counter would make two durable
        // entries look adjacent when a sensation occurred between them.
        //
        // AxonEntryEvent is an intersection that CONTAINS AxonStimulusEvent,
        // so for any K in AxonStimulusType the two payload types are the same
        // type — TS just can't prove it through the intersection for a generic
        // K. Narrowed to this one key rather than the old union-wide cast.
        let entry: AxonEntry
        if (STIMULUS_TRANSIENT_EVENTS.has(type)) {
            entry = envelope(type, data, ctx) as AxonEntry
            await retainSensory(entry, type)
        } else {
            entry = await commitEntry(type, data as AxonEntryEvent[K], ctx)
        }
        // commitEntry returns the general AxonEntry shape (shared machinery
        // for every commit); K constrained to AxonStimulusType guarantees
        // this specific entry is stimulus-shaped.
        stimuli._push(entry as AxonStimulusEntry)
        return entry
    }

    /**
     * The next sequence number. Read by a BuildRecorder still writing into
     * this same file — the build's closing events land after the runtime
     * has opened, and two counters issuing the same values would corrupt
     * the order every reader sorts on.
     */
    function nextSeq(): number {
        return seq
    }

    // ── load ─────────────────────────────────────────────────────────────────

    const existing = await home.data.sessions.exists(opts.root, opts.sessionId)

    const prior = existing
        ? (await home.data.sessions.read(opts.root, opts.sessionId)) as (AxonSessionEvent | AxonKernelEvent | AxonEntry)[]
        : []

    if (existing) {
        // one file, one total order — classify each event into its read view
        // from its own type namespace, the same rule the write path uses
        for (const event of prior) {
            if (isEntryEvent(event.type)) entries.push(event as AxonEntry)
            else if (isKernelEvent(event.type)) keep(event as AxonKernelEvent)
            else log.push(event as AxonSessionEvent)
        }

        // restore the seq high-water mark before the first commit
        seq = prior.reduce((max, e) => Math.max(max, e.time.seq + 1), 0)
    }
    // The ring's events consumed seqs the log never saw — continue past them too.
    if (persist) seq = Math.max(seq, (await telemetry.last()) + 1)

    // The agent's older sessions held to the retention rule — see Retention. Not
    // awaited: clearing what earlier sessions left must never delay this one.
    if (persist) {
        const retention = Retention({ root: opts.root })
        retention.plan({ now: Date.now(), current: opts.sessionId }).then(plan => retention.apply(plan)).catch((cause: unknown) => {
            commitError({ error: err("RETENTION_FAILED", { cause: cause }) })
        })
    }

    /**
     * A file holding ONLY build events is not a prior conversation — it is
     * this session's own build, written before the runtime existed (see
     * BuildRecorder). Opening onto it is still an open.
     *
     * Without this distinction every first boot reported itself as a
     * resume, because the build had already created the file. The seq
     * high-water mark above is still restored either way: the build's
     * events are real entries in the same total order, and continuing from
     * them is what keeps disk order authoritative.
     */
    const resuming = prior.some(event => !isBuildEvent(event.type))

    // The header, before anything else can append. No-ops when the file
    // already exists, so a resumed session keeps the header it opened with
    // and a build-created file gets one on the runtime's first touch.
    await home.data.sessions.open(opts.root, opts.sessionId, opts.agentId)

    /**
     * Only the session that OWNS the file narrates its beginning.
     *
     * Same rule `end()` applies to `axon:session:closed`, and for the same
     * reason: a non-persisting session is a projection of a record someone
     * else holds, so "this conversation began/resumed" is not its statement
     * to make. It is not enough that the append is dropped — the commit still
     * announces on the bus, and a confined agent's bus is forwarded to the
     * supervisor over the link.
     *
     * That is what put "session resumed" on every fresh boot: the supervisor
     * opened the file and correctly said `opened`, then the agent opened the
     * SAME path, found the events the supervisor had just written, and
     * announced `restored`. The `isBuildEvent` guard below could never have
     * caught it — by then the prior events were genuinely real.
     */
    if (persist) await commit(resuming ? "axon:session:restored" : "axon:session:opened", {})

    return {
        id: opts.sessionId,
        log: log as readonly AxonSessionEvent[],
        /** internal tick/phase/system telemetry — devtools/flame-graph material, never rendered to the user. */
        kernelLog: kernelLog as readonly AxonKernelEvent[],
        /** The oldest seq `kernelLog` still holds — 0 until the window first trims. Older events are on disk only. */
        get kernelFloor() { return kernelFloor },
        /** the session's one entry log */
        entries: entries as readonly AxonEntry[],
        /** The next sequence number — see nextSeq(). */
        get seq() { return nextSeq() },
        commit,

        /** append a typed entry to the session's one log — durable, then announced on the bus */
        commitEntry,

        /**
         * The sense pathway — NOT the entry log. See Stimuli() above for
         * why this is a separate object: ingest() durably commits to the
         * entry log (the permanent record) AND queues for delivery;
         * drain() only ever touches the ephemeral delivery queue, called by
         * the scheduler alone, once per invoke.
         */
        stimuli: {
            ingest,
            drain(): AxonStimulusEntry[] {
                return stimuli.drain()
            },
        },

        media: media,

        /** the error sink's commit path — bounded queue, never the ordered writer */
        commitError,

        /**
         * Drain queued appends. The ordered writer is awaited fully (it only
         * ever holds real, user-caused commits); the error queue is given a
         * hard ceiling since it can grow independently of anything the user
         * did and must never be the reason shutdown hangs.
         */
        async close(): Promise<void> {
            await drainWithTimeout(writer, "session writer")
            await errorQueue.drain()
            // The ring settles last and under a ceiling, for the same reason
            // the error queue does: it fills at sensor rate, independently of
            // anything the user asked for, and a debug window must never be
            // the reason a shutdown hangs.
            await Promise.race([
                Promise.all([sensory.drain(), telemetry.drain(), media.drain()]),
                new Promise<void>(resolve => setTimeout(resolve, DRAIN_TIMEOUT_MS)),
            ])
            // Release the append handles last — every writer above has
            // settled, so the bytes are durable and only the descriptors
            // remain. A long-lived host (the TUI, which opens many sessions)
            // would otherwise leak one fd per session it has ever loaded.
            await home.close(opts.root)
        },
    }
}

type SessionStateHandle = Awaited<ReturnType<typeof SessionState>>

/**
 * Roughly the bytes a value holds in memory — for bounding a window, never
 * for accounting. A long run of numbers is judged by its length, not walked:
 * a field is the case that matters, and walking it would cost what holding
 * it does.
 */
function weigh(value: unknown): number {
    if (typeof value === "string") return 16 + value.length * 2
    if (typeof value !== "object" || value === null) return 8
    if (ArrayBuffer.isView(value)) return 64 + value.byteLength
    if (Array.isArray(value)) {
        if (value.length > 16 && typeof value[0] === "number") return 16 + value.length * 8
        let total = 16
        for (const item of value) total += weigh(item)
        return total
    }
    let total = 32
    for (const key in value) total += 16 + weigh((value as Record<string, unknown>)[key])
    return total
}

// ── AxonSession ───────────────────────────────────────────────────────────────

/**
 * The agent's memory: one session per agent, swappable at runtime.
 *
 * Manager over a loaded SessionState — callers (the kernel above all) never
 * hold the inner state, so switch() can swap sessions with nobody downstream
 * knowing. Reads come from the in-memory entry cache; writes flow through
 * the single commit pipeline: durable first, bus second.
 *
 * No thread concept: one session is always exactly one continuous entry
 * log. Multiple independent conversations are multiple Axon() instances
 * (each its own session), a host-level (TUI) concern this file has no
 * opinion on.
 */
export async function AxonSession(opts: AxonSessionOpts) {
    const agentId = opts.blueprint.agent.name
    const root = path.resolve(opts.blueprint.paths.root, opts.blueprint.paths.data)

    const persist = opts.persist !== false

    let current = await SessionState({
        sessionId: opts.blueprint.session.id,
        agentId,
        root,
        bus: opts.bus,
        persist,
    })
    const queued = new Set<(entry: AxonStimulusEntry) => void>()

    return {
        get id() { return current.id },

        /** The next sequence number — a build recorder writing into the same file continues above it. */
        get seq() { return current.seq },

        /** the session lifecycle log — runtime/continuity facts */
        get log() { return current.log },

        /** internal tick/phase/system telemetry — devtools/flame-graph material, never rendered to the user */
        get kernelLog() { return current.kernelLog },

        /** Where the kernelLog window begins — see SessionState. */
        get kernelFloor() { return current.kernelFloor },

        /** the session's one entry log */
        get entries() { return current.entries },

        /** commit a session-level event (kernel telemetry, runtime facts) */
        commit<K extends keyof AxonEventMap>(type: K, data: AxonEventMap[K], ctx?: CommitContext) {
            return current.commit(type, data, ctx)
        },

        /** append a typed entry to the session's one log */
        commitEntry<K extends keyof AxonEntryEvent>(type: K, data: AxonEntryEvent[K], ctx?: CommitContext) {
            return current.commitEntry(type, data, ctx)
        },

        /**
         * Run one bracketed operation: commits `:start`, then `:complete` or
         * `:failed`, whatever happens.
         *
         * The runtime counterpart of the build's `span()`, and it exists for
         * the same reason: instrumentation that lies is worse than none. A
         * hand-written triad drops its `:complete` on any early return and
         * its `:failed` on any throw path the author did not picture, and a
         * flame graph containing a span that never closes shows a phantom
         * duration running to the end of the log. One `finally` makes that
         * unrepresentable.
         *
         * Typed against AxonEventMap rather than a hand-written name union,
         * so the payloads are checked at the call site and adding a span is
         * a declaration in the event map plus a call — never a cast.
         *
         * The opening facts are REPEATED on both closing halves, as the
         * build's span() does. Bracket-matching identifies a span by the
         * discriminating fields in its payload (tick, phase, name, id), so a
         * `:complete` that dropped them would not pair with its own `:start`
         * — the span would read as one opened and never closed, plus an
         * orphan close, and the flame graph would show a phantom duration.
         */
        async span<K extends AxonSpanName, T>(
            name: K,
            start: AxonEventMap[`${K}:start`],
            run: () => Promise<T>,
            complete?: (value: T) => Omit<AxonEventMap[`${K}:complete`], "durationMs">,
        ): Promise<T> {
            const began = Date.now()
            await current.commit(`${name}:start` as keyof AxonEventMap, start as never)
            try {
                const value = await run()
                await current.commit(`${name}:complete` as keyof AxonEventMap, {
                    ...(start as object),
                    ...(complete ? complete(value) : {}),
                    durationMs: Date.now() - began,
                } as never)
                return value
            } catch (cause) {
                await current.commit(`${name}:failed` as keyof AxonEventMap, {
                    ...(start as object),
                    error: err(cause).toJSON(),
                    durationMs: Date.now() - began,
                } as never)
                throw cause
            }
        },

        /**
         * The sense pathway — durable ingest (commit + delivery queue) and
         * drain (scheduler-only, ephemeral). See SessionState's own
         * `stimuli` for why this isn't the entry log.
         */
        stimuli: {
            async ingest<K extends AxonStimulusType>(type: K, data: AxonStimulusEvent[K]) {
                const entry = await current.stimuli.ingest(type, data)
                for (const listener of queued) listener(entry as AxonStimulusEntry)
                return entry
            },
            /** Told of each stimulus once it is there to drain — the bus announces it before that. Returns an unsubscribe function. */
            onQueued(listener: (entry: AxonStimulusEntry) => void): () => void {
                queued.add(listener)
                return () => queued.delete(listener)
            },
            drain() { return current.stimuli.drain() },
        },

        /**
         * Keep heavy bytes beside the session and get the reference an event
         * carries instead — see media.ts.
         */
        media: {
            keep(bytes: Uint8Array, mime: string) { return current.media.keep(bytes, mime) },
        },

        /**
         * Run fn with this session as err()'s attribution scope — every
         * AxonError constructed downstream (through awaits, callbacks,
         * nested calls) lands as this session's own canonical "axon:error" event.
         * Established ONLY at the runtime's well-defined entry points
         * (Axon() construction, each kernel wake, reload) — never littered
         * through leaf code; err() itself stays context-free. Reads
         * `current` at delivery time, so a switch() mid-flight re-points
         * attribution without re-wrapping.
         */
        scope<T>(fn: () => T): T {
            return errScope.run(error => current.commitError({ error }), fn)
        },

        /**
         * Explicit failure boundary for errors created in an isolated cognet
         * bundle (which carries its own @axon/err sink). The kernel reports
         * the caught failure into the owning session instead of assuming the
         * throw site's package copy could reach this runtime's scope.
         */
        reportError(error: AxonEventMap["axon:error"]["error"]): void {
            current.commitError({ error })
        },

        /** swap to a different session: load next fully, go live, drain the old writer */
        async switch(sessionId: string) {
            const next = await SessionState({ sessionId, agentId, root, bus: opts.bus, persist })
            const previous = current
            current = next
            await previous.close()
        },

        /** record axon:session:closed and guarantee everything is on disk */
        async end() {
            // Only the session that OWNS the file records its closing.
            //
            // A non-persisting session is a projection of a record someone
            // else holds; its own shutdown is not an event in that record.
            // Committing anyway put two `axon:session:closed` entries in one
            // log — the agent's, forwarded over the link, and the
            // supervisor's own — which reads as the session having ended
            // twice.
            if (persist) await current.commit("axon:session:closed", {})
            await current.close()
        },
    }
}

export type AxonSessionT = Awaited<ReturnType<typeof AxonSession>>
