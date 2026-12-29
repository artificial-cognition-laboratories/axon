import { describe, expect, it } from "bun:test"
import type { AxonEntry } from "@arcforge/types"
import { foldTimeline, IncrementalTimeline, resolveVerbosity, type TimelineItem, type ToolCallItem } from "../../../src/timeline"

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
        const read = () => calls(timeline.items({ entries: entries, events: [], kernelEvents: [], verbosity: resolveVerbosity(undefined), turnTimings: [], idle: false, windowSize: 10 }))
        const before = read()[0]!.activities[0]!
        expect(before.phase).toBe("declared")
        entries.push(result(2, "s"))
        const after = read()
        expect(after).toHaveLength(1)
        expect(after[0]!.activities[0]!.phase).toBe("done")
        // A row is a prop: what was drawn is replaced, not changed under it.
        expect(before.phase).toBe("declared")
    })
})
