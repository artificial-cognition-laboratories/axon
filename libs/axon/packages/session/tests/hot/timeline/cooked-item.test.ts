import { describe, expect, test } from "bun:test"
import { coalesceInstalls, coalesceReloads, seqOf, settlePending } from "../../../src/timeline"
import type { TimelineItem } from "../../../src/timeline"

/**
 * "Cooked for 4m 21s" — the turn timing, as a timeline row.
 *
 * SYNTHETIC: no entry, never committed. A duration is a fact about the WAIT
 * rather than about what was said, so writing one to the log would put a
 * number in the durable record every later reader has to skip past — and
 * would double-render on any client replaying the same session.
 *
 * These rows STAY, which is what `afterSeq` is for: each has to remain under
 * the turn it describes as the conversation grows above it. Without an anchor
 * every timing would slide to the bottom together.
 */

const cooked = (afterSeq: number, durationMs = 261_000): TimelineItem =>
    ({ kind: "cooked", durationMs, afterSeq })

function sessionItem(seq: number, type: string): TimelineItem {
    return { kind: "session", entry: { id: `e${seq}`, type, time: { seq }, data: {} } as never }
}

describe("the cooked row's anchor", () => {
    test("reports the seq it follows, not a sentinel", () => {
        // seqOf used to answer MAX_SAFE_INTEGER, which was right when the row
        // was always last and is wrong now that several persist in place — it
        // would drag every one of them to the end of any sort.
        expect(seqOf(cooked(7))).toBe(7)
    })

    test("orders with the turn it describes, not after everything", () => {
        const items = [cooked(1), sessionItem(5, "cognet:output:text"), sessionItem(1, "cognet:output:text")]
        const sorted = [...items].sort((a, b) => seqOf(a) - seqOf(b))

        // The timing for turn 1 sorts among the turn-1 rows, leaving the
        // later message below it — an earlier turn's row must not float down.
        expect(sorted.at(-1)).toEqual(sessionItem(5, "cognet:output:text"))
    })

    test("two turns keep separate rows", () => {
        // Distinct anchors, so both survive. Keyed on duration instead, two
        // turns that took the same time would collide and the v-for would
        // drop one.
        const items = [cooked(3, 1_000), cooked(9, 1_000)]

        expect(new Set(items.map(seqOf)).size).toBe(2)
    })
})

describe("the cooked row through the fold pipeline", () => {
    test("survives the fold helpers untouched", () => {
        // Each helper walks the timeline looking for its own item kinds. One
        // that dropped an unknown kind would delete the row silently —
        // visible only as a timing that never appears.
        const items: TimelineItem[] = [sessionItem(1, "cognet:output:text"), cooked(1)]

        expect(coalesceReloads(items)).toContainEqual(cooked(1))
        expect(coalesceInstalls(items)).toContainEqual(cooked(1))
        expect(settlePending(items)).toContainEqual(cooked(1))
    })

    test("does not break a coalescing run it sits beside", () => {
        // Reload runs coalesce by ADJACENCY, so an unrecognised item between
        // two reloads would split them into separate rows.
        const items: TimelineItem[] = [
            sessionItem(1, "axon:reload:start"),
            sessionItem(2, "axon:reload:complete"),
            cooked(2),
        ]

        const out = coalesceReloads(items)

        expect(out.at(-1)).toEqual(cooked(2))
        expect(out.filter(item => item.kind === "session").length).toBe(0)
    })
})

/**
 * The splice — how the page places timings among the folded items.
 *
 * Modelled here rather than driven through the page, which needs a booted
 * platform: the rule is the arithmetic, and this is the arithmetic.
 */
function splice(items: TimelineItem[], timings: Array<{ afterSeq: number; durationMs: number }>): TimelineItem[] {
    if (timings.length === 0) return items
    const byAnchor = new Map(timings.map(t => [t.afterSeq, t.durationMs]))
    const out: TimelineItem[] = []
    for (const item of items) {
        out.push(item)
        const durationMs = byAnchor.get(seqOf(item))
        if (durationMs !== undefined) out.push({ kind: "cooked", durationMs, afterSeq: seqOf(item) })
    }
    return out
}

describe("splicing timings into the timeline", () => {
    test("each row lands directly under the entry it followed", () => {
        const items = [sessionItem(1, "a"), sessionItem(2, "b"), sessionItem(3, "c")]
        const out = splice(items, [{ afterSeq: 2, durationMs: 5_000 }])

        expect(out.map(i => (i.kind === "cooked" ? "cooked" : seqOf(i)))).toEqual([1, 2, "cooked", 3])
    })

    test("several turns each keep their own place", () => {
        // The whole point of persisting: an earlier turn's timing stays put
        // instead of sliding down behind the later one.
        const items = [sessionItem(1, "a"), sessionItem(2, "b"), sessionItem(3, "c")]
        const out = splice(items, [
            { afterSeq: 1, durationMs: 1_000 },
            { afterSeq: 3, durationMs: 2_000 },
        ])

        expect(out.map(i => (i.kind === "cooked" ? `c${i.durationMs}` : seqOf(i))))
            .toEqual([1, "c1000", 2, 3, "c2000"])
    })

    test("a timing whose anchor is not present is dropped", () => {
        // The anchor may be filtered out by verbosity or scrolled out of the
        // mounted window. A duration with no visible turn above it describes
        // nothing the user can see, so it must not float to the end.
        const items = [sessionItem(1, "a")]
        const out = splice(items, [{ afterSeq: 99, durationMs: 5_000 }])

        expect(out.some(i => i.kind === "cooked")).toBe(false)
    })

    test("no timings leaves the timeline untouched", () => {
        const items = [sessionItem(1, "a"), sessionItem(2, "b")]

        expect(splice(items, [])).toBe(items)
    })
})
