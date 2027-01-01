import type { AxonEntry, AxonKernelEvent, AxonSessionEvent } from "@arcforge/types"
import {
    answered,
    applyActivities,
    emptyActivityIndex,
    syncActivityIndex,
    coalesceInstalls,
    coalesceReloads,
    groupTasks,
    TASK_STEMS,
    foldTimeline,
    seqOf,
    settlePending,
    foldScripts,
    foldWork,
    type TimelineItem,
    type ToolCallItem,
} from "./fold"
import { isEntryVisible, isKernelVisible, isVisible, type ResolvedVerbosity } from "./visibility"

/**
 * The chat timeline, built once and extended as events arrive.
 *
 * ── The problem this exists to solve ────────────────────────────────────────
 *
 * Folding the timeline from the raw logs is O(total events). Doing that inside
 * a `computed` invalidated by every committed entry makes streaming O(N²) over
 * the session: each token pays for the whole conversation behind it. It is
 * synchronous, so the cost is not a slow timeline but a blocked event loop —
 * input, the spinner and the stream itself all stall behind it. Measured on
 * the old path: 7.5ms per token at 51k entries, 33ms at 205k, ~550ms at 3.3M,
 * against a 16ms frame.
 *
 * ── Where the cost actually was ─────────────────────────────────────────────
 *
 * Profiled per stage at 205k entries, the split is lopsided:
 *
 *   filter + foldTimeline   33.6ms   walk every ENTRY
 *   sort/coalesce/attach     1.4ms   walk the folded ITEMS
 *
 * because folding collapses roughly 21:1. So this cache is narrow on purpose:
 * it retains the per-ENTRY work and leaves the per-ITEM tail alone, rebuilt on
 * each read over the rendered window. Optimising the tail would buy ~2% and
 * cost the guarantee that coalescing sees the timeline exactly as the old code
 * presented it.
 *
 * ── Why identity, not length ────────────────────────────────────────────────
 *
 * `agents.session` is not always a growing live log. It is a live cell's
 * arrays, OR a static off-disk preview while flicking through `^`, OR an empty
 * session. Those swap under this cache with no notification. Keying on
 * `length` alone would read a different session's array as "the same one, with
 * new items" and splice two conversations together — a preview of a 900-entry
 * session landing on top of a live 900-entry one and rendering as neither.
 *
 * So the cursor is only trusted when the ARRAY IDENTITY is unchanged and the
 * length has not shrunk. Anything else is a different log: rebuild from
 * scratch, which is exactly the old behaviour and always correct.
 *
 * Append-in-place (`session.value.entries.push(...)`, what the live cell does)
 * keeps identity, so the common path stays incremental. A snapshot() or a
 * preview swap replaces the array, which is caught here and rebuilds.
 *
 * ── Invariant ───────────────────────────────────────────────────────────────
 *
 * `items()` must return exactly what the equivalent full rebuild returns.
 * That is not a claim to trust on inspection — `tests/perf/equivalence.test.ts`
 * asserts it against the full pipeline across appends, swaps and shrinks.
 */

/** One folded log, plus the cursor and identity that make the fold resumable. */
type FoldedLog<TSource, TItem> = {
    /** The array this fold was built from — identity is the cache key. */
    source: readonly TSource[] | null
    /** How many elements of `source` have been folded in. */
    consumed: number
    items: TItem[]
}

function emptyLog<TSource, TItem>(): FoldedLog<TSource, TItem> {
    return { source: null, consumed: 0, items: [] }
}

/**
 * Can we extend this fold, or must it be rebuilt?
 *
 * Append-only growth of the SAME array is the only resumable case. A different
 * array is a different session; a shorter one has had history rewritten
 * (compression) and every cursor into it is meaningless.
 */
function isAppendOf<TSource>(log: FoldedLog<TSource, unknown>, source: readonly TSource[]): boolean {
    return log.source === source && source.length >= log.consumed
}

export type TimelineInput = {
    entries: readonly AxonEntry[]
    events: readonly AxonSessionEvent[]
    kernelEvents: readonly AxonKernelEvent[]
    verbosity: ResolvedVerbosity
    /**
     * Turn durations, anchored to the seq each one followed. Applied at read
     * time rather than folded in: they are view state about the WAIT, they can
     * change without any log growing, and they must land next to their anchor
     * wherever it ended up after coalescing.
     */
    turnTimings: ReadonlyArray<{ afterSeq: number; durationMs: number }>
    /**
     * Whether anything is still running. Drives settlePending — a spinner must
     * not outlive an interrupt.
     */
    idle: boolean
    /** Whether the agent itself is gone, and with it anything it left running. */
    ended: boolean
    /**
     * How many items the view will render. The per-item tail runs over this
     * window instead of the whole timeline, which is what keeps a read O(window)
     * rather than O(items).
     */
    windowSize: number
}

export type IncrementalTimeline = ReturnType<typeof IncrementalTimeline>

export type TimelineT = ReturnType<typeof IncrementalTimeline>

export function IncrementalTimeline() {
    /**
     * Entries fold to items, EXCEPT chunked emissions: a group of chunks is one
     * growing row. `openGroups` maps a live group id to its index in `entryItems`
     * so an arriving chunk extends that row in O(1) instead of rescanning.
     */
    let entryLog: FoldedLog<AxonEntry, TimelineItem> = emptyLog()
    let openGroups = new Map<string, number>()
    /**
     * Tool calls awaiting their result, by call id.
     *
     * The same cross-batch problem as `openGroups`, for the same reason: a call
     * and the result that answers it are ONE row, but they arrive as separate
     * entries — often many entries apart, with the whole script's output in
     * between. A fold that only ever sees one entry at a time cannot pair them,
     * so it must remember the open calls itself. Without this the result
     * renders as an orphan row under the call, which is exactly what
     * `foldTimeline` produces for a result whose call it cannot see.
     */
    let openCalls = new Map<string, TimelineItem & { kind: "tool-call" }>()

    /**
     * Telemetry indexed so far — see syncActivityIndex.
     *
     * Held beside the folded logs and reset with them: it describes one
     * session's kernel log, and carrying it across a source swap would attach
     * another session's activities to these rows.
     */
    let activityIndex = emptyActivityIndex()

    let eventLog: FoldedLog<AxonSessionEvent, TimelineItem> = emptyLog()
    let kernelLog: FoldedLog<AxonKernelEvent, TimelineItem> = emptyLog()
    /** When the agent last started. Whatever was under way before then died with the process that ran it. */
    let bootedAtSeq = -1

    /**
     * The verbosity every retained item was folded under.
     *
     * Visibility is applied WHILE folding, so an item's presence in the cache
     * is a decision made under one profile. Changing the profile re-decides
     * every one of them, and nothing about the source arrays changes to signal
     * it — the logs are identical, so the identity check would happily resume
     * and keep serving rows filtered by the old setting. Turning kernel
     * telemetry on would appear to do nothing until the next event arrived.
     */
    let foldedUnder: ResolvedVerbosity | null = null

    /**
     * Fold one entry into `entryLog.items`, extending an open chunk group when
     * the entry belongs to one.
     *
     * Delegates the actual folding to `foldTimeline` on a single-entry batch, so
     * tool-call pairing, orphan handling and every other rule stay defined in
     * exactly one place. The only thing reimplemented here is chunk-group
     * continuation, because that is inherently cross-batch state.
     */
    function absorbEntry(entry: AxonEntry): void {
        // A result belongs on its call's row, not on one of its own.
        if (entry.type === "cognet:action:result" || entry.type === "cognet:output:step:result") {
            const call = openCalls.get((entry.data as { for: string }).for)
            if (call) {
                answered(call, entry as NonNullable<ToolCallItem["result"]>)
                openCalls.delete((entry.data as { for: string }).for)
                return
            }
            // No matching call — an orphan. Never silently dropped; falls
            // through and renders as a plain entry, same as foldTimeline does.
        }

        const chunk = (entry.data as { chunk?: { of: string; final?: boolean } }).chunk

        if (chunk) {
            const at = openGroups.get(chunk.of)
            if (at !== undefined) {
                // A continuation of a row already on screen.
                //
                // A FRESH item and a fresh entry, not a mutation of the one in
                // place. The renderer receives the row as a prop and reads
                // `entry.data.content` from it; Vue re-renders a component only
                // when its props change IDENTITY, so growing the string inside
                // the existing object updates nothing on screen. That shipped
                // as a reply whose first chunk rendered and whose every later
                // chunk was silently dropped — the text simply stopped
                // mid-word, with the full content present in the log and in
                // this cache but never painted.
                //
                // The old full rebuild never hit this because foldChunks
                // allocated a new entry on every pass, so identity changed for
                // free. Doing it explicitly here is what keeps that property
                // while still folding incrementally: one small allocation per
                // chunk, against a whole-log walk per chunk.
                //
                // The concatenation itself is NOT the quadratic it resembles:
                // JavaScriptCore represents `a + b` as a rope, so each append
                // is O(1) and flattening happens once, lazily, when the string
                // is read. Measured constant (~0.018µs) from 4k to 256k
                // appends. `tests/perf` guards this — anything that forces the
                // rope flat inside this loop reintroduces O(M²) in reply length.
                const previous = (entryLog.items[at] as { entry: AxonEntry }).entry
                const target = previous.data as {
                    content?: string; transcript?: string; caption?: string
                }
                const incoming = entry.data as {
                    content?: string; transcript?: string; caption?: string
                }

                // Concatenating fields accumulate; everything else the newest
                // chunk wins — the same assembly rule as foldChunks.
                const merged = { ...target, ...incoming }
                if (typeof target.content === "string" && typeof incoming.content === "string") merged.content = target.content + incoming.content
                if (typeof target.transcript === "string" && typeof incoming.transcript === "string") merged.transcript = target.transcript + incoming.transcript
                if (typeof target.caption === "string" && typeof incoming.caption === "string") merged.caption = target.caption + incoming.caption

                entryLog.items[at] = {
                    ...(entryLog.items[at] as TimelineItem & { kind: "entry" }),
                    entry: { ...previous, data: merged } as AxonEntry,
                } as TimelineItem

                if (chunk.final) openGroups.delete(chunk.of)
                return
            }
        }

        // A new row. foldTimeline owns what an entry becomes; copy the data so a
        // later chunk extends OUR object and never mutates the session's own
        // immutable record.
        for (const item of foldTimeline([], [entry])) {
            if (chunk && item.kind === "entry") {
                const copy = { ...item, entry: { ...item.entry, data: { ...item.entry.data } } } as TimelineItem
                if (!chunk.final) openGroups.set(chunk.of, entryLog.items.length)
                entryLog.items.push(copy)
                continue
            }
            if (item.kind === "tool-call") openCalls.set(item.id, item)
            entryLog.items.push(item)
        }
    }

    /** Bring one log up to date with its source, rebuilding if it is not an append. */
    function sync<TSource>(
        log: FoldedLog<TSource, TimelineItem>,
        source: readonly TSource[],
        onReset: () => void,
        absorb: (element: TSource) => void,
    ): FoldedLog<TSource, TimelineItem> {
        if (!isAppendOf(log, source)) {
            log.items = []
            log.consumed = 0
            log.source = source
            onReset()
        }
        for (let index = log.consumed; index < source.length; index++) absorb(source[index]!)
        log.consumed = source.length
        return log
    }

    /**
     * The timeline as the view should render it.
     *
     * O(new entries + window), never O(session), on every path except a source
     * swap — where a full rebuild is the correct and only safe answer.
     */
    function items(input: TimelineInput): TimelineItem[] {
        // A changed verbosity re-decides what every retained item was kept for.
        // Compared field-by-field rather than by identity: resolveVerbosity()
        // builds a fresh object on each call, so an identity check would report
        // a change on every read and defeat the cache entirely.
        if (foldedUnder === null
            || foldedUnder.session !== input.verbosity.session
            || foldedUnder.kernel !== input.verbosity.kernel
            || foldedUnder.cognet !== input.verbosity.cognet) {
            entryLog = emptyLog()
            eventLog = emptyLog()
            kernelLog = emptyLog()
            openGroups = new Map()
            openCalls = new Map()
            activityIndex = emptyActivityIndex()
            foldedUnder = input.verbosity
        }

        entryLog = sync(entryLog, input.entries, () => {
            openGroups = new Map()
            openCalls = new Map()
        }, entry => {
            if (isEntryVisible(entry, input.verbosity)) absorbEntry(entry)
        })

        eventLog = sync(eventLog, input.events, () => { bootedAtSeq = -1 }, entry => {
            if (entry.type === "axon:boot:start") bootedAtSeq = entry.time.seq
            if (isVisible(entry, input.verbosity)) eventLog.items.push({ kind: "session", entry })
        })

        kernelLog = sync(kernelLog, input.kernelEvents, () => {}, entry => {
            if (isKernelVisible(entry, input.verbosity)) kernelLog.items.push({ kind: "kernel", entry })
        })

        // Merge three seq-ordered lists, taking only the newest `windowSize`
        // rows. Each list is ordered by construction (append-only logs stamped
        // with a monotonic seq), so this is a linear merge rather than a sort —
        // the sort it replaces was re-establishing an order that was never lost.
        //
        // Merging from the END is what keeps a read independent of session
        // length. A forward merge of the full lists would be O(items) per token,
        // and items grow without bound: at 3.3M entries that residual alone cost
        // ~2ms per token, still drifting upward, for rows that were then thrown
        // away by the window. Walking backwards from the newest row stops after
        // `windowSize` and never touches the history behind it.
        //
        // Trimming BEFORE coalescing is a behavioural choice, not just an
        // optimisation: coalescing folds runs of ADJACENT rows, and the window
        // is what the user sees, so a run must coalesce over the visible rows.
        // Slicing afterwards could split a coalesced row and show "reloaded
        // (3x)" for reloads that are not all on screen.
        const visible = newestBySeq(input.windowSize, eventLog.items, kernelLog.items, entryLog.items)

        // groupTasks LAST of the folds: it swallows the session events between
        // a task's brackets, so the coalescers must have already had their
        // chance at the rows they own. A module install inside a connect flow
        // is still one "installed" row — it just renders indented under the
        // block instead of on its own.
        /**
         * The activity index is CARRIED, not rebuilt.
         *
         * `attachActivities` used to index the whole kernel log on every read,
         * and a read happens on every keystroke, streamed token and repaint —
         * so a cost proportional to the session was paid at interaction
         * frequency. Measured at 3.3ms over 12,000 telemetry events with zero
         * rows to attach to, because the index was built before anything asked
         * what was visible.
         *
         * The log is append-only, so the index only ever grows: syncing the
         * tail is O(new events), and applying it is O(window).
         */
        activityIndex = syncActivityIndex(activityIndex, input.kernelEvents)

        const interruptedAtSeq = input.ended ? Infinity : visible.reduce((seq, item) => item.kind === "entry" && item.entry.type === "axon:interrupt"
            ? Math.max(seq, item.entry.time.seq) : seq, bootedAtSeq)
        const folded = applyActivities(
            groupTasks(coalesceInstalls(coalesceReloads(foldScripts(visible))), TASK_STEMS),
            activityIndex,
        )
        const settled = input.idle || interruptedAtSeq >= 0 ? settlePending(folded, interruptedAtSeq, input.idle) : folded
        const work = foldWork(settled)

        return input.turnTimings.length === 0 ? work : withTimings(work, input.turnTimings)
    }

    return {
        items,
        /** Total folded rows, ignoring the window — what the "N earlier messages" hint counts. */
        get total(): number {
            return eventLog.items.length + kernelLog.items.length + entryLog.items.length
        },
    }
}

/**
 * The newest `count` rows across several seq-ordered lists, in seq order.
 *
 * A backwards k-way merge: repeatedly take the HIGHEST-seq row still available
 * and stop once `count` have been taken, then reverse. Cost is O(count × lists)
 * regardless of how long the lists are, which is the property that makes a read
 * independent of session length.
 *
 * Equivalent to merging everything and slicing the tail, without building the
 * discarded prefix.
 */
function newestBySeq(count: number, ...lists: TimelineItem[][]): TimelineItem[] {
    const present = lists.filter(list => list.length > 0)
    if (present.length === 0) return []
    if (count <= 0) return []

    // One list needs no merging — take its tail directly.
    if (present.length === 1) {
        const only = present[0]!
        return only.length > count ? only.slice(only.length - count) : only.slice()
    }

    const cursors = present.map(list => list.length - 1)
    const out: TimelineItem[] = []

    while (out.length < count) {
        let from = -1
        let high = Number.NEGATIVE_INFINITY
        for (let list = 0; list < present.length; list++) {
            const cursor = cursors[list]!
            if (cursor < 0) continue
            const seq = seqOf(present[list]![cursor]!)
            // `>=` so that among equal seqs the LAST list wins, matching the
            // forward merge's tie-break (which took the first list's row first,
            // and therefore places it earlier in the output).
            if (seq >= high) {
                high = seq
                from = list
            }
        }
        if (from === -1) break
        out.push(present[from]![cursors[from]!]!)
        cursors[from]!--
    }

    return out.reverse()
}

/**
 * Splice turn durations in after the rows they describe.
 *
 * By POSITION rather than by sorting: a duration belongs immediately after one
 * specific row, and these rows persist, so each must stay under its own turn as
 * the conversation grows above it. A timing whose anchor is not in the window is
 * dropped — a duration with no visible turn above it describes nothing.
 */
function withTimings(items: TimelineItem[], timings: ReadonlyArray<{ afterSeq: number; durationMs: number }>): TimelineItem[] {
    const byAnchor = new Map(timings.map(timing => [timing.afterSeq, timing.durationMs]))
    const out: TimelineItem[] = []
    for (const item of items) {
        out.push(item)
        const anchor = seqOf(item)
        const durationMs = byAnchor.get(anchor)
        if (durationMs !== undefined) out.push({ kind: "cooked", durationMs, afterSeq: anchor })
    }
    return out
}

/**
 * A pool of timelines, one per source.
 *
 * ── The cost this removes ───────────────────────────────────────────────────
 *
 * An IncrementalTimeline is incremental with respect to ONE log: it holds the
 * folded items, the open chunk groups, the open tool calls and the activity
 * index, and `sync` rebuilds all of them the moment the source array identity
 * changes. That is correct — continuing one session's fold against another's
 * entries would attach the wrong rows — and it means a single shared instance
 * pays a FULL REBUILD on every swap.
 *
 * Session preview (`^`) swaps on every arrow key. Holding the key therefore
 * rebuilt a whole session's fold per repeat: measured at 22ms against a
 * realistic list of ten sessions, which caps the preview at ~45fps and is what
 * made scrolling the list feel unlike a terminal. With a timeline per session
 * it is 0.04ms — the rebuild happens once, the first time each is shown.
 *
 * ── Why keyed rather than one-per-caller ────────────────────────────────────
 *
 * The caller renders ONE timeline at a time and does not know, at construction,
 * which sessions it will be asked for. A key it already has — the session id —
 * is what turns "the timeline" into "this session's timeline" without the page
 * managing a map of its own.
 *
 * ── Bounded, and evicted least-recently-used ────────────────────────────────
 *
 * Each retained timeline holds that session's folded rows, so an unbounded map
 * keyed by session id is a slow leak proportional to how many sessions a user
 * flicks through. The cap is what an arrow key can traverse comfortably; an
 * evicted session simply rebuilds when it is next shown, which is the cost this
 * existed to avoid paid once rather than every repeat.
 */
const MAX_TIMELINES = 24

export function TimelinePool() {
    const pool = new Map<string, TimelineT>()

    return {
        /** This key's timeline, created on first use. */
        for(key: string): TimelineT {
            const existing = pool.get(key)
            if (existing) {
                // Refresh LRU position — a Map preserves insertion order, so
                // re-inserting moves this key to the newest end.
                pool.delete(key)
                pool.set(key, existing)
                return existing
            }

            const created = IncrementalTimeline()
            pool.set(key, created)

            if (pool.size > MAX_TIMELINES) {
                const oldest = pool.keys().next()
                if (!oldest.done) pool.delete(oldest.value)
            }
            return created
        },

        /** Drop everything — a profile switch, where every key is stale at once. */
        clear(): void {
            pool.clear()
        },
    }
}

export type TimelinePoolT = ReturnType<typeof TimelinePool>
