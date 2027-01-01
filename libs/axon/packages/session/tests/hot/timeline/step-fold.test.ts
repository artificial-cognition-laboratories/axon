import { describe, expect, it } from "bun:test"
import type { AxonEntry, AxonSessionEvent } from "@arcforge/types"
import { axonWork, foldTimeline, IncrementalTimeline, resolveVerbosity, type TimelineItem, type ToolCallItem } from "../../../src/timeline"

const at = (seq: number) => ({ seq: seq, ms: seq * 1000 })
const step = (seq: number, id: string) => ({ type: "cognet:output:step", time: at(seq), data: { channel: "", id: id, tool: "Bash", activity: "proc:exec", data: { command: "ls" } } }) as unknown as AxonEntry
const result = (seq: number, id: string, ok = true) => ({ type: "cognet:output:step:result", time: at(seq), data: { channel: "", for: id, ok: ok, content: ok ? "a" : "", ...(ok ? {} : { error: { kind: "exception", message: "no such folder" } }) } }) as unknown as AxonEntry
const calls = (items: TimelineItem[]): ToolCallItem[] => items.flatMap(item => item.kind === "work" ? item.calls : item.kind === "tool-call" ? [item] : [])

describe("a step a model took with a tool of its own", () => {
    it("is a call with the one thing it did, under way until it is answered", () => {
        expect(calls(foldTimeline([], [step(1, "s")]))[0]).toMatchObject({ id: "s", result: null, activities: [{ activity: "proc:exec", phase: "declared", data: { command: "ls" } }] })
        expect(calls(foldTimeline([], [step(1, "s"), result(2, "s")]))[0]!.activities[0]!.phase).toBe("done")
        expect(calls(foldTimeline([], [step(1, "s"), result(2, "s", false)]))[0]!.activities[0]).toMatchObject({ phase: "failed", error: "no such folder" })
    })

    it("is settled by an answer that arrives after it was drawn", () => {
        const timeline = IncrementalTimeline()
        const entries = [step(1, "s")]
        const read = () => calls(timeline.items({ entries: entries, events: [], kernelEvents: [], verbosity: resolveVerbosity(undefined), turnTimings: [], idle: false, ended: false, windowSize: 10 }))
        const before = read()[0]!.activities[0]!
        expect(before.phase).toBe("declared")
        entries.push(result(2, "s"))
        const after = read()
        expect(after).toHaveLength(1)
        expect(after[0]!.activities[0]!.phase).toBe("done")
        // A row is a prop: what was drawn is replaced, not changed under it.
        expect(before.phase).toBe("declared")
    })

    const work = (entries: AxonEntry[], more: { events?: AxonSessionEvent[]; ended?: boolean } = {}) => {
        const item = IncrementalTimeline().items({ entries: entries, events: more.events ?? [], kernelEvents: [], verbosity: resolveVerbosity(undefined), turnTimings: [], idle: false, ended: more.ended ?? false, windowSize: 10 })
            .find(item => item.kind === "work")
        if (item?.kind !== "work") throw new Error("no work row")
        return axonWork(item)
    }

    it("shows the command it ran, not the name of the tool", () => {
        expect(work([step(1, "s")]).calls[0]!.source).toEqual({ text: "ls", lang: "bash" })
        const read = { ...step(1, "r"), data: { channel: "", id: "r", tool: "Read", activity: "file:read", data: { path: "/a" } } } as unknown as AxonEntry
        expect(work([read]).calls[0]!.source).toBeNull()
    })

    it("says how long the oldest one still under way has been", () => {
        expect(work([step(1, "a"), result(2, "a"), step(3, "b"), step(4, "c")]).since).toBe(3000)
        expect(work([step(1, "a"), result(2, "a")]).since).toBeNull()
    })

    it("is over once the agent that took it has started again, and not before", () => {
        const booted = (seq: number) => ({ type: "axon:boot:start", time: at(seq), data: {} }) as unknown as AxonSessionEvent
        expect(work([step(5, "s")], { events: [booted(1)] })).toMatchObject({ pending: true })
        expect(work([step(5, "s")], { events: [booted(1), booted(9)] })).toMatchObject({ pending: false, calls: [{ interrupted: true }] })
    })

    it("is over once the agent is gone", () => {
        expect(work([step(1, "s")], { ended: true })).toMatchObject({ pending: false, since: null })
    })
})
