import { describe, it, expect } from "bun:test"
import { applyActivities, attachActivities, emptyActivityIndex, foldTimeline, syncActivityIndex } from "../../../src/timeline"
import type { AxonEntry } from "@arcforge/types"

/**
 * Attaching activities must not write into the fold's cache.
 *
 * ── The corruption this produced ────────────────────────────────────────────
 *
 * `attachActivities` assigned `item.activities` directly. The items it is given
 * come from the incremental fold's RETAINED cache (`entryLog.items`), so that
 * assignment wrote into the cache itself — and every later render re-derived
 * the activity list from the whole kernel log and assigned it again.
 *
 * The tool-call row renders one line per activity (`v-for="row in
 * activities"`), so a cached row's measured height grew on every render while
 * its content did not. The timeline filled with gaps: rows reserving many lines
 * and painting almost none.
 *
 * The tell was the repro. Correct on a fresh mount, wrong the instant a message
 * was sent — because a fresh mount rebuilds the cache and a send re-renders
 * against it. Resizing the terminal did NOT fix it, which ruled layout out
 * entirely: a resize forces full reflow, and reflowing a row that genuinely
 * carries fifty activity rows measures fifty rows.
 *
 * Every other stage of this fold is pure, and `settlePending` beside it already
 * returns new objects for exactly this reason.
 */

let seq = 0
const action = (commandId: string): AxonEntry => ({
    id: commandId,
    type: "cognet:action:typescript",
    time: { ms: ++seq, seq },
    context: { agentId: "a", sessionId: "s" },
    data: { id: commandId, content: "await fs.read('x')" },
} as unknown as AxonEntry)

const activity = (commandId: string, id: string) => ({
    type: "process:activity",
    time: { seq: ++seq },
    data: { commandId, id, activity: "file:read", phase: "complete", data: {} },
})

const toolCalls = (items: ReturnType<typeof foldTimeline>) =>
    items.filter((item): item is Extract<typeof item, { kind: "tool-call" }> => item.kind === "tool-call")

describe("attachActivities does not mutate what it is given", () => {
    it("leaves the input untouched", () => {
        // The cache IS the input. Writing to it is the whole defect.
        const cached = foldTimeline([], [action("cmd-1")])
        const before = toolCalls(cached)[0]!

        attachActivities(cached, [activity("cmd-1", "a1")])

        // `foldTimeline` initialises it empty, so the input row must STILL be
        // empty — the attach happened on the copy.
        expect(before.activities).toHaveLength(0)
    })

    it("returns the activities on a COPY", () => {
        const cached = foldTimeline([], [action("cmd-1")])

        const attached = attachActivities(cached, [activity("cmd-1", "a1")])

        expect(toolCalls(attached)[0]!.activities).toHaveLength(1)
    })

    it("does not accumulate across repeated renders", () => {
        // THE bug, in the shape it actually occurred: one cache, rendered
        // repeatedly, against a kernel log that only grows.
        const cached = foldTimeline([], [action("cmd-1")])
        const events = [activity("cmd-1", "a1"), activity("cmd-1", "a2")]

        const first = attachActivities(cached, events)
        const second = attachActivities(cached, events)
        const third = attachActivities(cached, events)

        // Two activities, however many times the timeline is rendered.
        expect(toolCalls(first)[0]!.activities).toHaveLength(2)
        expect(toolCalls(second)[0]!.activities).toHaveLength(2)
        expect(toolCalls(third)[0]!.activities).toHaveLength(2)
    })

    it("does not accumulate denials across renders either", () => {
        // Same assignment, same cache, same growth — and denials render one
        // line each too.
        const cached = foldTimeline([], [action("cmd-1")])
        const denial = {
            type: "process:policy:denied",
            time: { seq: ++seq },
            data: { id: "d1", commandId: "cmd-1", module: "shell", fn: "shell.run:git", rule: "denied" },
        }

        attachActivities(cached, [denial])
        const second = attachActivities(cached, [denial])

        expect(toolCalls(second)[0]!.denials).toHaveLength(1)
    })

    it("returns the same array when there is nothing to attach", () => {
        // The early return is a real optimisation on a hot path — a timeline
        // with no telemetry must not allocate a copy per row per render.
        const cached = foldTimeline([], [action("cmd-1")])

        expect(attachActivities(cached, [])).toBe(cached)
    })

    it("leaves rows that are not tool calls alone", () => {
        // Identity, not just equality: a row nothing attaches to must not be
        // reallocated, or every render invalidates every component's props.
        const cached = foldTimeline([], [action("cmd-1")])
        const attached = attachActivities(cached, [activity("cmd-other", "a1")])

        for (let i = 0; i < cached.length; i++) expect(attached[i]).toBe(cached[i])
    })
})

/**
 * A settled activity must change the ROW's identity, not just its fields.
 *
 * ── The stuck spinner ───────────────────────────────────────────────────────
 *
 * `activity-row.vue` takes the row as a prop and spins while
 * `phase === "declared"`. Vue re-renders a component only when its props change
 * IDENTITY, so merging a `done` phase into the existing object updated the data
 * and repainted nothing: spinners kept turning on work that had finished, on
 * turns that had ended minutes earlier.
 *
 * The runtime was never at fault — every activity in the observed session
 * emitted both phases under the same id (203 of 203 settled). The events
 * arrived; the screen did not follow.
 *
 * ── Why it appeared when it did ─────────────────────────────────────────────
 *
 * It was invisible while the index was rebuilt from the whole kernel log on
 * every read: that allocated fresh rows each time, so identity changed by
 * accident. Carrying the index across reads — the fix that made a keystroke
 * O(1) instead of O(session) — removed the accident and exposed the mutation
 * underneath it.
 *
 * A performance fix surfacing a latent correctness bug is worth naming: the old
 * behaviour was right for the wrong reason, and nothing tested the reason.
 */
describe("a settled activity re-renders", () => {
    const declared = (commandId: string, id: string) => ({
        type: "process:activity",
        time: { seq: ++seq },
        data: { commandId, id, activity: "file:read", phase: "declared", data: {} },
    })
    const done = (commandId: string, id: string) => ({
        type: "process:activity",
        time: { seq: ++seq },
        data: { commandId, id, activity: "file:read", phase: "done", data: { path: "x.ts" } },
    })

    it("gives the row a new identity when its phase settles", () => {
        // THE bug, in one assertion: same object means no repaint.
        const cached = foldTimeline([], [action("cmd-1")])

        const pending = attachActivities(cached, [declared("cmd-1", "a1")])
        const rowBefore = toolCalls(pending)[0]!.activities![0]!

        const settled = attachActivities(cached, [declared("cmd-1", "a1"), done("cmd-1", "a1")])
        const rowAfter = toolCalls(settled)[0]!.activities![0]!

        expect(rowAfter).not.toBe(rowBefore)
        expect(rowAfter.phase).toBe("done")
    })

    it("carries the settle across an INCREMENTAL sync, not just a rebuild", () => {
        // The path that actually runs. A rebuild allocates fresh rows and would
        // pass this by accident, which is exactly how the bug hid.
        const events: unknown[] = [declared("cmd-1", "a1")]
        const index = syncActivityIndex(emptyActivityIndex(), events as never[])
        const cached = foldTimeline([], [action("cmd-1")])

        const rowBefore = toolCalls(applyActivities(cached, index))[0]!.activities![0]!

        events.push(done("cmd-1", "a1"))
        syncActivityIndex(index, events as never[])
        const rowAfter = toolCalls(applyActivities(cached, index))[0]!.activities![0]!

        expect(rowAfter).not.toBe(rowBefore)
        expect(rowAfter.phase).toBe("done")
    })

    it("keeps the data merged across phases", () => {
        // Replacing must not lose what the earlier phase carried — the settle
        // adds fields rather than restating all of them.
        const events = [
            { type: "process:activity", time: { seq: ++seq }, data: { commandId: "cmd-1", id: "a1", activity: "file:read", phase: "declared", data: { path: "x.ts" } } },
            { type: "process:activity", time: { seq: ++seq }, data: { commandId: "cmd-1", id: "a1", activity: "file:read", phase: "done", data: { bytes: 42 } } },
        ]
        const cached = foldTimeline([], [action("cmd-1")])

        const row = toolCalls(attachActivities(cached, events as never[]))[0]!.activities![0]!

        expect(row.data).toMatchObject({ path: "x.ts", bytes: 42 })
    })
})
