import { describe, expect, it } from "bun:test"
import { coalesceReloads, foldTimeline, seqOf } from "../../../src/timeline"
import type { TimelineItem } from "../../../src/timeline"
import type { AxonSessionEvent, AxonEntry } from "@arcforge/types"

let seq = 0
// Returns the SESSION variant specifically, not the whole union: it always
// builds one, and typing it as TimelineItem meant callers reading `.entry`
// off the result were reading a property most variants do not have.
function session(type: string, data: Record<string, unknown> = {}): Extract<TimelineItem, { kind: "session" }> {
    const entry = {
        id: `e${seq}`,
        type,
        time: { ms: seq, seq: seq++ },
        context: { agentId: "a", sessionId: "s" },
        data,
    } as unknown as AxonSessionEvent
    return { kind: "session", entry }
}

function user(content: string): TimelineItem {
    const entry = {
        id: `e${seq}`,
        type: "cognet:stimulus:text",
        time: { ms: seq, seq: seq++ },
        context: { agentId: "a", sessionId: "s" },
        data: { channel: "user", content },
    } as unknown as AxonEntry
    return { kind: "entry", entry: entry as never }
}

describe("coalesceReloads", () => {
    it("folds one start+complete pair into a single reload item", () => {
        const out = coalesceReloads([
            session("axon:reload:start"),
            session("axon:reload:complete", { durationMs: 10, toolCount: 2 }),
        ])

        expect(out.length).toBe(1)
        expect(out[0]).toMatchObject({ kind: "reload", count: 1 })
        expect((out[0] as { entry: { type: string } }).entry.type).toBe("axon:reload:complete")
    })

    it("compresses consecutive reload cycles into one row with a count", () => {
        const out = coalesceReloads([
            session("axon:reload:start"),
            session("axon:reload:complete", { durationMs: 10, toolCount: 2 }),
            session("axon:reload:start"),
            session("axon:reload:complete", { durationMs: 12, toolCount: 3 }),
            session("axon:reload:start"),
            session("axon:reload:failed", { error: { message: "boom" } }),
        ])

        expect(out.length).toBe(1)
        expect(out[0]).toMatchObject({ kind: "reload", count: 3 })
        expect((out[0] as { entry: { type: string } }).entry.type).toBe("axon:reload:failed")
    })

    it("a non-reload item breaks the run into separate rows", () => {
        const out = coalesceReloads([
            session("axon:reload:start"),
            session("axon:reload:complete", { durationMs: 10, toolCount: 2 }),
            user("hello"),
            session("axon:reload:start"),
            session("axon:reload:complete", { durationMs: 11, toolCount: 2 }),
        ])

        expect(out.map(i => i.kind)).toEqual(["reload", "entry", "reload"])
        expect(out.filter(i => i.kind === "reload").every(i => (i as { count: number }).count === 1)).toBe(true)
    })

    it("a pending reload (start with no terminal yet) survives as its own row", () => {
        const out = coalesceReloads([session("axon:reload:start")])
        expect(out.length).toBe(1)
        expect((out[0] as { entry: { type: string } }).entry.type).toBe("axon:reload:start")
    })

    it("leaves non-reload session events untouched", () => {
        const out = coalesceReloads([session("axon:boot:complete", { durationMs: 5 }), user("hi")])
        expect(out.map(i => i.kind)).toEqual(["session", "entry"])
    })

    it("reload rows keep the seq of their first event for stable ordering", () => {
        const items = [
            session("axon:reload:start"),
            session("axon:reload:complete", { durationMs: 10, toolCount: 1 }),
        ]
        const firstSeq = seqOf(items[0]!)
        const out = coalesceReloads(items)
        expect(seqOf(out[0]!)).toBe(firstSeq)
    })
})

describe("foldTimeline reload interplay", () => {
    it("session reload events flow through foldTimeline untouched (coalescing is a later pass)", () => {
        const items = foldTimeline(
            [session("axon:reload:start").entry as AxonSessionEvent] as AxonSessionEvent[],
            [],
        )
        expect(items.length).toBe(1)
        expect(items[0]!.kind).toBe("session")
    })
})
