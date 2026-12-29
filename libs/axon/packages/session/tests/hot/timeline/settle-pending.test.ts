import { describe, expect, test } from "bun:test"
import { settlePending } from "../../../src/timeline"
import type { TimelineItem } from "../../../src/timeline"

/**
 * On interrupt, no row may still claim to be working.
 *
 * An activity row spins while `phase === "declared"` and only a real
 * `process:activity` settle event closes it. After Escape the kernel aborts
 * immediately and a spawned process is killed outright — but a tool already
 * inside an `await` unwinds on its own schedule, so its settle event can lag.
 * A spinner still turning past Escape reads as "the interrupt did nothing",
 * which is exactly when a user presses it again.
 */

function toolCall(activities: Array<{ id: string; activity?: string; phase: "declared" | "done" | "failed"; error?: string }>): TimelineItem {
    return {
        kind: "tool-call",
        call: { time: { seq: 1 }, data: { id: "cmd-1" } },
        result: null,
        activities: activities.map(a => ({
            id: a.id,
            activity: a.activity ?? "file:read",
            phase: a.phase,
            data: {},
            seq: 1,
            ...(a.error !== undefined ? { error: a.error } : {}),
        })),
    } as unknown as TimelineItem
}

const phases = (items: TimelineItem[]) =>
    (items[0] as { activities?: Array<{ phase: string }> }).activities?.map(a => a.phase)

describe("settlePending", () => {
    test("closes a still-pending row", () => {
        const settled = settlePending([toolCall([{ id: "a", phase: "declared" }])])
        expect(phases(settled)).toEqual(["failed"])
    })

    test("marks it interrupted, so the row says WHY it stopped", () => {
        const settled = settlePending([toolCall([{ id: "a", phase: "declared" }])])
        const activities = (settled[0] as { activities: Array<{ error?: string }> }).activities
        expect(activities[0]?.error).toBe("interrupted")
    })

    test("leaves already-settled rows exactly as they were", () => {
        // A tool that finished before the interrupt reported a real outcome;
        // overwriting it would turn a completed read into a failed one.
        const settled = settlePending([toolCall([
            { id: "a", phase: "done" },
            { id: "b", phase: "failed", error: "ENOENT" },
        ])])
        expect(phases(settled)).toEqual(["done", "failed"])
    })

    test("keeps an existing error message rather than replacing it", () => {
        const settled = settlePending([toolCall([{ id: "a", phase: "failed", error: "ENOENT" }])])
        const activities = (settled[0] as { activities: Array<{ error?: string }> }).activities
        expect(activities[0]?.error).toBe("ENOENT")
    })

    test("settles only the pending rows in a mixed set", () => {
        const settled = settlePending([toolCall([
            { id: "a", phase: "done" },
            { id: "b", phase: "declared" },
            { id: "c", phase: "declared" },
        ])])
        expect(phases(settled)).toEqual(["done", "failed", "failed"])
    })

    test("leaves a managed process open until its real exit event arrives", () => {
        const settled = settlePending([toolCall([{ id: "deploy", activity: "proc:spawn", phase: "declared" }])])
        expect(phases(settled)).toEqual(["declared"])
    })

    test("an explicit interrupt stops a managed process and its script", () => {
        const settled = settlePending([toolCall([{ id: "deploy", activity: "proc:spawn", phase: "declared" }])], 2)
        expect(phases(settled)).toEqual(["failed"])
        expect(settled[0]).toMatchObject({ interrupted: true, activities: [{ error: "interrupted" }] })
    })

    test("an older interrupt cannot stop a later script", () => {
        const settled = settlePending([toolCall([{ id: "deploy", activity: "proc:spawn", phase: "declared" }])], 0)
        expect(phases(settled)).toEqual(["declared"])
    })

    test("does not mutate the input — the log stays the honest record", () => {
        // Applied at RENDER time. The events on disk are what the runtime
        // actually observed, and a settle event that never arrived must not be
        // invented in the session log.
        const original = toolCall([{ id: "a", phase: "declared" }])
        settlePending([original])
        expect((original as { activities: Array<{ phase: string }> }).activities[0]?.phase).toBe("declared")
    })

    test("passes through items with nothing pending, by reference", () => {
        const item = toolCall([{ id: "a", phase: "done" }])
        const settled = settlePending([item])
        expect(settled[0]).toBe(item)
    })

    test("leaves non-tool-call items alone", () => {
        const entry = { kind: "entry", entry: { time: { seq: 1 } } } as unknown as TimelineItem
        const settled = settlePending([entry])
        expect(settled[0]).toBe(entry)
    })

    test("tolerates a tool call with no activities", () => {
        const bare = { kind: "tool-call", call: { time: { seq: 1 }, data: { id: "x" } }, result: null } as unknown as TimelineItem
        expect(() => settlePending([bare])).not.toThrow()
        expect(settlePending([bare])[0]).toBe(bare)
    })

    test("an empty timeline is unchanged", () => {
        expect(settlePending([])).toEqual([])
    })
})
