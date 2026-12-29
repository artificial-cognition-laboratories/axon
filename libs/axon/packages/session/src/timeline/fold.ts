import type { AxonKernelEvent, AxonSessionEvent, AxonEntry, AxonEntryOf } from "@arcforge/types"
import type { WorkView } from "./work"
import { foldChunks, isSpanEnd, isSpanStart, spanStem } from "@arcforge/types"

/**
 * One tool invocation and its outcome, folded into a single visual block.
 * result is null while the call is still pending — the loop always runs
 * another tick after cognet:action:typescript, so pending is a real, observable
 * state, not just "hasn't rendered yet".
 */
export type ToolCallItem = {
    kind: "tool-call"
    id: string
    /** A script the agent ran, or a step a model took with a tool of its own — whose one activity says all of it. */
    call: AxonEntryOf<"cognet:action:typescript"> | AxonEntryOf<"cognet:output:step">
    result: AxonEntryOf<"cognet:action:result"> | AxonEntryOf<"cognet:output:step:result"> | null
    /** Render-only state: an interrupt ended this call before its result arrived. */
    interrupted: boolean
    /**
     * Semantic activities the script declared while running (capsule:activity
     * events, declare+settle folded into one row each, seq-ordered). Empty
     * for scripts that emit nothing — those render as raw code, same as ever.
     */
    activities: ActivityRow[]
    /**
     * Calls policy REFUSED during this block, in the order they were refused.
     *
     * Rendered beneath the call as its own rows. Empty for almost every block,
     * which is the point: a non-empty list is the user's own policy stopping
     * their agent, and it used to be invisible — `process:policy:denied` was
     * durable, carried everything a reader needs, and had no consumer anywhere
     * in the TUI.
     */
    denials: DenialRow[]
}

/** Consecutive healthy tool scripts, presented as one piece of agent work. */
export type WorkGroupItem = {
    kind: "work"
    calls: ToolCallItem[]
    /** The latest semantic actions across every call, at most ten. */
    activities: ActivityRow[]
    /** Every semantic activity in the group, including the ones summarised. */
    activityCount: number
    /** A process can outlive the script that started it, so this is derived
     * from ALL activities rather than the six rows currently shown. */
    hasPendingActivity: boolean
    /** A leading TypeScript comment, if the agent supplied one. */
    narration: string | null
    /** seq of the first script — the group's stable visual anchor. */
    seq: number
}

/**
 * One refused call.
 *
 * `fn` and `rule` both matter and neither substitutes for the other: `fn` says
 * WHICH call was stopped (a block may make ten and have one refused), `rule`
 * says why in a form that implies the fix — a missing rule wants one added, an
 * explicit deny wants one removed, a refused escalation means a person said no.
 */
export type DenialRow = {
    id: string
    fn: string
    module: string
    rule: string
    /** seq of the denial — orders rows within their block. */
    seq: number
}

/**
 * One activity's declare + settle folded into a single row. `activity` is
 * deliberately a plain string, not ActivityType — the vocabulary is
 * additive-only, and a log written by a NEWER runtime must still fold and
 * render (generically) in an older TUI rather than being dropped.
 */
export type ActivityRow = {
    id: string
    activity: string
    phase: "declared" | "done" | "failed"
    /** Declared payload merged with the settle payload — settle wins per key. */
    data: Record<string, unknown>
    error?: string
    /** seq of the declare — orders rows within their script. */
    seq: number
}

/**
 * One or more consecutive hot-reload cycles folded into a single visual
 * row. `entry` is the latest reload:* event of the run — axon:reload:start
 * means a reload is in flight; complete/failed is the settled outcome.
 *
 * `lastSettled` is the most recent complete/failed this row has ever
 * shown, kept even after a new axon:reload:start reopens the run — a
 * DIFFERENT field from `entry` specifically so the renderer always has a
 * real outcome to keep displaying instead of going blank the moment a
 * fresh cycle starts (reload-event.vue renders nothing for a bare
 * axon:reload:start; without this, an already-visible "reloaded" row would
 * flicker out on every subsequent file save, not just stay pending
 * silently on the FIRST cycle the way the empty-state comment intends).
 */
export type ReloadItem = {
    kind: "reload"
    entry: AxonSessionEvent
    lastSettled: AxonSessionEvent | null
    /** reload cycles folded into this row */
    count: number
    /** seq of the run's first event — pins the row's timeline position */
    seq: number
}

/**
 * One module install or uninstall op folded into a single visual row —
 * same shape and same reasoning as ReloadItem (start/complete/failed
 * coalesced, lastSettled kept across a reopened run so the row never
 * blinks out). Keyed by module name so two different modules installing
 * back-to-back render as two rows, not one row that jumps between names.
 */
export type InstallItem = {
    kind: "install"
    op: "install" | "uninstall"
    /** What was installed. Absent on events written before extensions existed. */
    artifact: "module" | "extension"
    name: string
    entry: AxonSessionEvent
    lastSettled: AxonSessionEvent | null
    count: number
    seq: number
}

/**
 * How long a turn took — "Cooked for 4m 21s".
 *
 * SYNTHETIC: no entry, and never committed. A duration is a fact about the
 * WAIT rather than about what was said, so writing one to the log would put a
 * number in the durable record that every later reader has to skip past — and
 * would double-render on any client that replayed the same session.
 *
 * `afterSeq` is the entry it follows. These rows STAY, so each one has to
 * remain under the turn it describes as the conversation grows above it;
 * without an anchor every timing would slide to the bottom together. It is
 * spliced in by position rather than sorted, because it belongs immediately
 * after one specific row rather than at a coordinate of its own.
 */
/**
 * A bracketed operation and the steps that ran inside it — one visual block.
 *
 * The DATA already describes this: every operation in the runtime is an
 * `AxonSpan` (start / complete / failed), and nesting is recovered by
 * bracket-matching rather than a parent pointer, because the session has one
 * serialised writer and one wake at a time (see events/span.ts). "What
 * happened inside this span" is exactly "the events between its start and its
 * end" — not an approximation.
 *
 * So this adds no new event kind. It groups what is already emitted: a parent
 * span, and every session event between its two halves rendered as an indented
 * step. `:connect` is the first consumer; `axon:boot` and deploy are the same
 * shape and get the rendering for free.
 *
 * The steps are kept as raw entries rather than pre-formatted strings — the
 * component decides how a step reads, the same split every other item kind
 * here uses.
 */
export type TaskItem = {
    kind: "task"
    /** The span stem — "axon:connect". Names the block and picks its title. */
    stem: string
    /** The opening event, for its payload (which connector, which agent). */
    start: AxonSessionEvent
    /** The closing event once it lands — null while the block is still running. */
    settled: AxonSessionEvent | null
    /** Everything between the brackets, in seq order. */
    steps: AxonSessionEvent[]
    seq: number
}

export type CookedItem = { kind: "cooked"; durationMs: number; afterSeq: number }

/**
 * The marker that a script started.
 *
 * Deliberately thin: it carries no logs and no outcome, because a script does
 * not own its output — everything it causes is an ordinary session event
 * rendering at top level. This row exists so a reader knows WHY the agent
 * began working.
 */
export type ScriptItem = {
    kind: "script"
    /** The run id — stable, and what the row is keyed on. */
    id: string
    name: string
    /** seq of the opening bracket — pins the row's timeline position. */
    seq: number
}

export type TimelineItem =
    | { kind: "message"; id: string; role: "user" | "assistant"; text: string }
    | { kind: "compaction"; id: string; phase: "running" | "done" | "failed"; before?: number; after?: number; error?: string }
    | { kind: "notice"; id: string; text: string; tone: "dim" | "warn" | "error" }
    | { kind: "tools"; id: string; work: WorkView; recent: boolean }
    | CookedItem
    | ScriptItem
    | { kind: "session"; entry: AxonSessionEvent }
    | { kind: "entry"; entry: Exclude<AxonEntry, { type: "cognet:action:typescript" }> }
    /** kernel telemetry interleaved when the verbosity profile asks for it */
    | { kind: "kernel"; entry: AxonKernelEvent }
    | ToolCallItem
    | WorkGroupItem
    | ReloadItem
    | InstallItem
    | TaskItem

/**
 * Fold session events + the session entries into a single seq-ordered
 * timeline, pairing each cognet:action:typescript with the cognet:action:result that
 * answers it (matched by data.id ↔ data.for) into one ToolCallItem —
 * they're one causally-linked block, not two independent timeline rows.
 *
 * A result whose `for` doesn't match any call in this batch (shouldn't
 * happen — result always follows its call in the same session) renders as
 * a plain entry rather than being silently dropped.
 */
export function foldTimeline(sessionEvents: AxonSessionEvent[], entries: AxonEntry[]): TimelineItem[] {
    const items: TimelineItem[] = sessionEvents.map(entry => ({ kind: "session", entry }))
    const callsById = new Map<string, ToolCallItem>()

    // chunked emissions fold to one row each (AxonChunk standard) — an
    // in-flight group (final not yet seen) is the live draft, growing in
    // place as chunks commit; no separate delta wire exists anymore.
    for (const entry of foldChunks(entries)) {
        if (entry.type === "cognet:action:typescript") {
            const call = entry as AxonEntryOf<"cognet:action:typescript">
            const item: ToolCallItem = { kind: "tool-call", id: call.data.id, call, result: null, interrupted: false, activities: [], denials: [] }
            callsById.set(call.data.id, item)
            items.push(item)
            continue
        }

        if (entry.type === "cognet:output:step") {
            const step = entry as AxonEntryOf<"cognet:output:step">
            const row: ActivityRow = { id: step.data.id, activity: step.data.activity, phase: "declared", data: { ...step.data.data }, seq: step.time.seq }
            const item: ToolCallItem = { kind: "tool-call", id: step.data.id, call: step, result: null, interrupted: false, activities: [row], denials: [] }
            callsById.set(step.data.id, item)
            items.push(item)
            continue
        }

        if (entry.type === "cognet:action:result" || entry.type === "cognet:output:step:result") {
            const result = entry as NonNullable<ToolCallItem["result"]>
            const call = callsById.get(result.data.for)
            if (call) {
                answered(call, result)
                continue // stays at the call's position — no separate timeline row
            }
            // Orphaned result (no matching call in this batch) — never silently drop it.
            items.push({ kind: "entry", entry: result })
            continue
        }

        items.push({ kind: "entry", entry })
    }

    return items.sort((a, b) => seqOf(a) - seqOf(b))
}

/**
 * What came of a call, put on its row. A step's one activity is settled by it;
 * a script's settle themselves. Replaced rather than mutated: a row is a prop.
 */
export function answered(call: ToolCallItem, result: NonNullable<ToolCallItem["result"]>): void {
    call.result = result
    if (result.type !== "cognet:output:step:result") return
    const { ok, error } = result.data
    call.activities = call.activities.map(row => ({ ...row, phase: ok ? "done" : "failed", ...(error ? { error: error.message } : {}) }))
}

/**
 * Fold capsule:activity session events (declare + settle paired by activity
 * id) into the ToolCallItems they belong to, matched by commandId ↔ the
 * tool call's entry id (one id per execution — kernel.ts runAndCommit).
 *
 * Takes the RAW kernel-telemetry event list (capsule:* caches into the
 * session's kernelLog view, not log — session.ts isKernelEvent), never
 * the visibility-filtered one: activities are absorbed into their
 * script's row, so they must reach the fold even when verbosity hides
 * standalone capsule plumbing. Activities with no matching tool call (a
 * run that never committed an entry) are simply not attached.
 */
/**
 * Minimal shape needed by the activity index. The public kernel-log union is
 * precise; this narrower input also accepts small event fixtures in fold tests.
 */
type TelemetryEvent = { type: string; data: unknown; time: { seq: number } }

/**
 * The activity index, built ONCE and extended as telemetry arrives.
 *
 * ── Why this is not a local ─────────────────────────────────────────────────
 *
 * `attachActivities` rebuilt both maps from the WHOLE kernel log on every
 * call, and it is called on every read of the timeline — which is every
 * keystroke, every streamed token, every repaint. So a cost proportional to
 * the session was paid at interaction frequency: measured at 3.3ms over 12,000
 * telemetry events, with ZERO rows to attach to, because the index is built
 * before anything asks what is visible.
 *
 * That is the reported lag. A frame budget for a keypress is a few
 * milliseconds; one function spending three of them re-deriving an index that
 * had not changed is why holding `:` dropped most of its repeats in a long
 * session and none in a short one.
 *
 * The log is APPEND-ONLY, so the index only ever grows. Consuming the tail is
 * the same trick the timeline fold itself uses (see incremental.ts) and it
 * turns per-read cost from O(session) into O(new events).
 */
export type ActivityIndex = {
    byCommand: Map<string, Map<string, ActivityRow>>
    denialsByCommand: Map<string, DenialRow[]>
    /** How much of the source has been folded in. */
    consumed: number
    /** Identity of the array it was built from — a swap means rebuild. */
    source: readonly TelemetryEvent[] | null
}

export function emptyActivityIndex(): ActivityIndex {
    return { byCommand: new Map(), denialsByCommand: new Map(), consumed: 0, source: null }
}

/**
 * Fold new telemetry into an index, in place.
 *
 * A source that is not an append of what was consumed — a session swap, a
 * reload, a replay — resets and rebuilds. That is the only safe answer: the
 * index describes one log, and continuing it against a different one would
 * attach another session's activities to these rows.
 */
export function syncActivityIndex(
    index: ActivityIndex,
    kernelEvents: readonly TelemetryEvent[],
): ActivityIndex {
    const appended = index.source === kernelEvents && kernelEvents.length >= index.consumed
    if (!appended) {
        index.byCommand = new Map()
        index.denialsByCommand = new Map()
        index.consumed = 0
    }
    index.source = kernelEvents

    absorbTelemetry(index, kernelEvents, index.consumed)
    index.consumed = kernelEvents.length
    return index
}

/**
 * Attach an already-built index to the visible rows.
 *
 * Split from the indexing so the expensive half runs once per NEW EVENT and
 * the cheap half runs per read.
 */
export function applyActivities(items: TimelineItem[], index: ActivityIndex): TimelineItem[] {
    if (index.byCommand.size === 0 && index.denialsByCommand.size === 0) return items

    return items.map(item => {
        if (item.kind !== "tool-call") return item

        const perCommand = index.byCommand.get(item.call.data.id)
        const denied = index.denialsByCommand.get(item.call.data.id)
        if (!perCommand && !denied) return item

        return {
            ...item,
            ...(perCommand ? { activities: [...perCommand.values()].sort((a, b) => a.seq - b.seq) } : {}),
            ...(denied ? { denials: [...denied].sort((a, b) => a.seq - b.seq) } : {}),
        }
    })
}

/**
 * Index one pass of telemetry. Kept whole and stateless over the maps so both
 * the incremental and one-shot paths fold events identically.
 */
function absorbTelemetry(index: ActivityIndex, kernelEvents: readonly TelemetryEvent[], from: number): void {
    const byCommand = index.byCommand
    const denialsByCommand = index.denialsByCommand

    for (let i = from; i < kernelEvents.length; i++) {
        const entry = kernelEvents[i]!
        if (entry.type === "process:policy:denied") {
            const event = entry.data as { id: string; commandId: string | null; module: string; fn: string; rule: string }
            // A host-initiated call belongs to no block and has nowhere to
            // hang — dropped rather than attached to whichever block happens
            // to be nearby, which would blame the wrong code.
            if (!event.commandId) continue
            const rows = denialsByCommand.get(event.commandId)
            const row: DenialRow = { id: event.id, fn: event.fn, module: event.module, rule: event.rule, seq: entry.time.seq }
            if (rows) rows.push(row)
            else denialsByCommand.set(event.commandId, [row])
            continue
        }
        if (entry.type !== "process:activity") continue
        const event = entry.data as {
            commandId: string | null
            id: string
            activity: string
            phase: ActivityRow["phase"]
            data: Record<string, unknown>
            error?: string
        }
        if (!event.commandId) continue

        let perCommand = byCommand.get(event.commandId)
        if (!perCommand) {
            perCommand = new Map()
            byCommand.set(event.commandId, perCommand)
        }

        const existing = perCommand.get(event.id)
        if (existing) {
            /**
             * REPLACED, not mutated.
             *
             * The row is a prop (`:row="row"` on activity-row.vue) and Vue
             * re-renders a component only when its props change IDENTITY.
             * Mutating in place left the object the component already held, so
             * a `done` phase updated the data and repainted nothing: the
             * spinner kept turning on work that had finished, across turns
             * that had ended minutes earlier.
             *
             * It was invisible while the index was rebuilt on every read —
             * every render allocated fresh rows, so identity changed for free.
             * Carrying the index across reads (the fix that made a keystroke
             * O(1)) removed that accident and exposed the mutation underneath
             * it.
             */
            perCommand.set(event.id, {
                ...existing,
                phase: event.phase,
                data: { ...existing.data, ...event.data },
                ...(event.error !== undefined ? { error: event.error } : {}),
            })
        } else {
            perCommand.set(event.id, {
                id: event.id,
                activity: event.activity,
                phase: event.phase,
                data: { ...event.data },
                ...(event.error !== undefined ? { error: event.error } : {}),
                seq: entry.time.seq,
            })
        }
    }

}

/**
 * One-shot: index the whole log and attach it.
 *
 * The composed form, for callers with no index to carry — tests, and any
 * surface rendering a transcript once. The hot path uses
 * `syncActivityIndex` + `applyActivities` so the O(session) half runs per NEW
 * EVENT rather than per read.
 *
 * ── A COPY per attached row, never a mutation of the one passed in ──────────
 *
 * The items come from the incremental fold's cache (`entryLog.items` in
 * incremental.ts), which is retained across renders — so assigning
 * `item.activities` wrote into the cache itself, and every subsequent render
 * re-derived the list and assigned it again.
 *
 * The tool-call row renders one line per activity (`v-for="row in
 * activities"`), so its measured height grew while its content did not. That
 * is the corruption it produced: rows reserving many lines and painting almost
 * none, a timeline of gaps, correct on a fresh mount and wrong again the
 * instant anything re-rendered.
 *
 * Copying is also what the fold's own contract says: every other stage here is
 * pure, and `settlePending` below already returns new objects for exactly this
 * reason.
 */
export function attachActivities(items: TimelineItem[], kernelEvents: readonly TelemetryEvent[]): TimelineItem[] {
    return applyActivities(items, syncActivityIndex(emptyActivityIndex(), kernelEvents))
}

/**
 * Fold adjacent healthy tool calls into one work row.
 *
 * Policy-refused calls remain their original card: the denied operation and
 * rule need the full diagnostic. A thrown call stays in the work group, whose
 * renderer carries its error line beneath the folded activity instead.
 */
export function foldWork(items: TimelineItem[]): TimelineItem[] {
    const out: TimelineItem[] = []
    let calls: ToolCallItem[] = []

    const flush = () => {
        if (calls.length === 0) return
        const allActivities = calls.flatMap(call => call.activities).sort((a, b) => a.seq - b.seq)
        // A long-running action must not disappear merely because six newer
        // short actions arrived. Prefer in-flight rows, then fill the
        // remaining visible slots with the newest settled rows. The card stays
        // bounded even if an agent manages many children at once.
        const openActivities = allActivities.filter(activity => activity.phase === "declared")
        const visibleOpenActivities = openActivities.slice(-10)
        const settledActivities = allActivities.filter(activity => activity.phase !== "declared")
        const settledLimit = Math.max(0, 10 - visibleOpenActivities.length)
        const activities = [...settledActivities.slice(settledLimit === 0 ? settledActivities.length : -settledLimit), ...visibleOpenActivities]
            .sort((a, b) => a.seq - b.seq)
        out.push({
            kind: "work",
            calls: calls,
            activities: activities,
            activityCount: allActivities.length,
            hasPendingActivity: openActivities.length > 0,
            narration: calls[0]!.call.type === "cognet:action:typescript" ? narrationOf(calls[0]!.call.data.content) : null,
            seq: calls[0]!.call.time.seq,
        })
        calls = []
    }

    for (const item of items) {
        if (isGroupableCall(item)) {
            calls.push(item)
            continue
        }
        flush()
        out.push(item)
    }
    flush()
    return out
}

function isGroupableCall(item: TimelineItem): item is ToolCallItem {
    return item.kind === "tool-call" && item.denials.length === 0
}

/** The first leading comment is the script author's optional work label. */
function narrationOf(source: string): string | null {
    const line = source.match(/^\s*\/\/\s*([^\n]+)/)?.[1]
        ?? source.match(/^\s*\/\*\s*([^*\n][\s\S]*?)\*\//)?.[1]
    if (!line) return null
    const narration = line.trim().replace(/\s+/g, " ")
    return narration.length > 0 ? narration : null
}

/**
 * Settle every still-pending activity row — what an interrupt renders.
 *
 * ── Why the UI cannot wait for the real settle event ────────────────────────
 *
 * An activity row spins while `phase === "declared"`, and only a
 * `process:activity` settle event closes it. On Escape the kernel aborts
 * immediately and a spawned process IS killed (procs.ts kills the tree), but a
 * tool already inside an `await` only unwinds when it returns on its own —
 * cancelling that would mean every tool author threading a signal, which is
 * not a contract this system puts on them.
 *
 * So the work may outlive the interrupt by a moment. What must NOT outlive it
 * is the claim that the work is still happening: a spinner running after the
 * user pressed Escape reads as "the interrupt did nothing", and the user
 * presses it again. This marks those rows for what they now are.
 *
 * Pure and applied at render time rather than mutating the session: the events
 * on disk are the honest record of what the runtime observed, and a settle
 * event that never arrived must not be invented in the log.
 */
export function settlePending(items: TimelineItem[], interruptedAtSeq = -1, idle = true): TimelineItem[] {
    return items.map(item => {
        if (item.kind !== "tool-call" || !item.activities) return item
        const interrupted = item.call.time.seq < interruptedAtSeq
        // `proc:spawn` has its own lifecycle. The creating script can finish
        // while a deployment, dev server, or other managed child keeps
        // running. Treating the agent's momentary idle state as its terminal
        // event erased the one row that told the user what was happening.
        const interruptible = item.activities.filter(activity => activity.phase === "declared" && (interrupted || (idle && activity.activity !== "proc:spawn")))
        if (interruptible.length === 0 && (!interrupted || item.result !== null)) return item

        return {
            ...item,
            interrupted: interrupted && item.result === null,
            activities: item.activities.map(activity => activity.phase === "declared" && (interrupted || (idle && activity.activity !== "proc:spawn"))
                ? { ...activity, phase: "failed" as const, error: activity.error ?? "interrupted" }
                : activity),
        }
    })
}

export function seqOf(item: TimelineItem): number {
    // The entry it follows. Sorting is not how it is placed (the page splices
    // it in directly), but a helper that reads seqOf on every item must get a
    // coherent answer rather than a sentinel that would drag it to the end.
    if (item.kind === "message" || item.kind === "compaction" || item.kind === "notice" || item.kind === "tools") throw new Error(`${item.kind} rows are not sequenced`)
    if (item.kind === "cooked") return item.afterSeq
    if (item.kind === "tool-call") return item.call.time.seq
    if (item.kind === "work") return item.seq
    if (item.kind === "reload" || item.kind === "install" || item.kind === "task" || item.kind === "script") return item.seq
    return item.entry.time.seq
}

/**
 * Group a bracketed operation and everything inside it into one TaskItem.
 *
 * Only spans named in `stems` are grouped. That is deliberate: every runtime
 * operation is a span, so grouping them all would swallow the whole timeline
 * into nested blocks. A stem opts IN when its steps are worth showing together
 * — a guided flow the user is watching, not background telemetry.
 *
 * An unclosed span still renders: `settled` stays null and the block shows as
 * running. A flow interrupted by a crash is exactly when its steps matter most,
 * so a missing closing bracket must never make the record disappear.
 *
 * Run AFTER the merge/sort, like coalesceReloads — grouping is about what the
 * user sees adjacent, and the closing half has to have arrived.
 */
/**
 * The spans that render as a block.
 *
 * Opt-in, not automatic: every runtime operation is a span, so grouping them
 * all would swallow the timeline into nested blocks. A stem belongs here when
 * its steps are worth watching together — a guided flow the user is waiting
 * on, not background telemetry.
 */
/**
 * Currently EMPTY, and that is honest rather than a gap.
 *
 * `groupTasks` is real and tested — every runtime operation is a span, so any
 * multi-step flow worth watching together can opt in by adding its stem here.
 * The connect flow was the first candidate and turned out not to need it: it
 * runs through the palette, where the user sees one step at a time and the
 * timeline receives only the outcome. Listing a stem nothing emits would be a
 * lie in the contract (see the types package's invariant 2), so this stays
 * empty until a flow genuinely wants a block.
 *
 * `axon:boot` and the deploy pipeline are the obvious next candidates.
 */
export const TASK_STEMS = [] as const satisfies readonly string[]

export function groupTasks(items: TimelineItem[], stems: readonly string[]): TimelineItem[] {
    const out: TimelineItem[] = []
    let open: TaskItem | null = null

    for (const item of items) {
        if (item.kind !== "session") {
            // A non-session item inside a block is not a step — the block is a
            // record of runtime operations, and an agent turn arriving mid-flow
            // belongs to the conversation, not to the task.
            out.push(item)
            continue
        }

        const type = item.entry.type
        const stem = spanStem(type)

        if (!open && isSpanStart(type) && stems.includes(stem)) {
            open = { kind: "task", stem, start: item.entry, settled: null, steps: [], seq: item.entry.time.seq }
            out.push(open)
            continue
        }

        if (open) {
            if (isSpanEnd(type) && stem === open.stem) {
                open.settled = item.entry
                open = null
            } else {
                open.steps.push(item.entry)
            }
            continue
        }

        out.push(item)
    }

    return out
}

/**
 * Turn `axon:script:start` into a marker row, and leave everything else alone.
 *
 * A script is a LAYER OVER the agent, not a container for it. The lines it
 * printed, the wakes it triggered and the agent's replies are ordinary session
 * events and render natively, at top level, in seq order — exactly as they
 * would have without a script. The only thing this adds is provenance:
 * otherwise the agent appears to start working on its own.
 *
 * An earlier version folded the logs and the terminal state INTO this row,
 * which made a script read like a tool call — a block that owns its output.
 * It does not, and the nesting was actively wrong: a script's output is the
 * session's output.
 *
 * The closing halves are dropped rather than rendered: `:complete` on a marker
 * has nothing to mark, and a bare "done" row under a script that already
 * printed its own results is noise. They stay on the DURABLE record, where
 * the flame graph reads them to close the bracket.
 */
export function foldScripts(items: TimelineItem[]): TimelineItem[] {
    const out: TimelineItem[] = []

    for (const item of items) {
        if (item.kind !== "session" || !item.entry.type.startsWith("axon:script:")) {
            out.push(item)
            continue
        }

        if (item.entry.type === "axon:script:start") {
            const data = item.entry.data as { id: string; name?: string }
            out.push({
                kind: "script",
                id: data.id,
                name: data.name ?? "script",
                seq: item.entry.time.seq,
            })
            continue
        }

        // `:log` renders as an ordinary session event — the `:` prefix that
        // marks system OUTPUT is applied by session-event.vue, not here.
        if (item.entry.type === "axon:script:log") {
            out.push(item)
            continue
        }

        // Completion and interruption only close the durable span. A failure is
        // different: it carries the structured error explaining why a script
        // stopped, so dropping it leaves the user with a marker and silence.
        if (item.entry.type === "axon:script:failed") {
            out.push(item)
        }
    }

    return out
}

/**
 * Collapse runs of consecutive reload:* session events in a seq-ordered
 * timeline into single ReloadItems — back-to-back file saves render as
 * one "reloaded (3x)" row instead of six lifecycle lines. Any non-reload
 * item breaks the run. Run AFTER the final merge/sort: only visual
 * adjacency in the timeline the user actually sees should coalesce.
 */
export function coalesceReloads(items: TimelineItem[]): TimelineItem[] {
    const out: TimelineItem[] = []
    let open: ReloadItem | null = null

    for (const item of items) {
        if (item.kind !== "session" || !item.entry.type.startsWith("axon:reload:")) {
            open = null
            out.push(item)
            continue
        }

        if (open) {
            open.entry = item.entry
            if (item.entry.type === "axon:reload:start") open.count++
            else open.lastSettled = item.entry // complete/failed — the new "last known outcome"
        } else {
            const settled = item.entry.type !== "axon:reload:start"
            open = { kind: "reload", entry: item.entry, lastSettled: settled ? item.entry : null, count: 1, seq: item.entry.time.seq }
            out.push(open)
        }
    }

    return out
}

/**
 * Same idea as coalesceReloads — collapses a RUN of consecutive install/
 * uninstall events into one row — but keyed by "op:name" within the run
 * (not pure adjacency), so two different modules installing back-to-back
 * render as two interleaved rows instead of one row jumping between names.
 * Any non-install item breaks every open run, same as coalesceReloads —
 * an install that finished, then a reload, then a SECOND install of the
 * same module must render as two separate rows, not fold the second one's
 * "installed" onto the first's already-rendered row.
 */
export function coalesceInstalls(items: TimelineItem[]): TimelineItem[] {
    const out: TimelineItem[] = []
    let open = new Map<string, InstallItem>()

    for (const item of items) {
        const isInstallEvent = item.kind === "session" && (item.entry.type.startsWith("axon:install:") || item.entry.type.startsWith("axon:uninstall:"))
        if (!isInstallEvent) {
            open = new Map()
            out.push(item)
            continue
        }

        const entry = item.entry
        const op: InstallItem["op"] = entry.type.startsWith("axon:install:") ? "install" : "uninstall"
        // Defaults to module: every event predating extension installs is one,
        // and a missing field must not read as a third unknown kind.
        const artifact = (entry.data as { artifact?: "module" | "extension" }).artifact ?? "module"
        const name = (entry.data as { name: string }).name
        const key = `${op}:${name}`
        const running = open.get(key)

        if (running) {
            running.entry = entry
            if (entry.type.endsWith(":start")) running.count++
            else running.lastSettled = entry
        } else {
            const settled = !entry.type.endsWith(":start")
            const row: InstallItem = { kind: "install", op, artifact, name, entry, lastSettled: settled ? entry : null, count: 1, seq: entry.time.seq }
            open.set(key, row)
            out.push(row)
        }
    }

    return out
}
