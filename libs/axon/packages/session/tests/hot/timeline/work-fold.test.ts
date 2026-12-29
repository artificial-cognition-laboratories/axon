import { describe, expect, it } from "bun:test"
import { foldWork, type ActivityRow, type TimelineItem, type ToolCallItem } from "../../../src/timeline"

function call(id: string, seq: number, opts: { comment?: string; result?: boolean; denied?: boolean; activities?: ActivityRow[] } = {}): ToolCallItem {
    return {
        kind: "tool-call",
        id: id,
        call: {
            type: "cognet:action:typescript",
            time: { seq },
            data: { id, content: `${opts.comment ? `// ${opts.comment}\n` : ""}await tool()` },
        } as ToolCallItem["call"],
        result: opts.result === false ? null : { data: {} } as ToolCallItem["result"],
        interrupted: false,
        activities: opts.activities ?? [],
        denials: opts.denied ? [{ id: `denial-${id}`, fn: "shell.run", module: "shell", rule: "deny", seq }] : [],
    }
}

const activity = (id: string, seq: number): ActivityRow => ({
    id, seq, activity: "file:read", phase: "done", data: { path: id },
})

describe("foldWork", () => {
    it("folds adjacent calls into one stable work row", () => {
        const out = foldWork([call("one", 10, { comment: "Inspect the renderer" }), call("two", 20)] as TimelineItem[])
        expect(out).toHaveLength(1)
        expect(out[0]).toMatchObject({ kind: "work", seq: 10, narration: "Inspect the renderer" })
        expect((out[0] as Extract<TimelineItem, { kind: "work" }>).calls.map(item => item.id)).toEqual(["one", "two"])
    })

    it("uses only a leading comment as narration", () => {
        const later = call("one", 10)
        const out = foldWork([{ ...later, call: { ...later.call, data: { id: "one", content: `await first()\n// this is implementation detail\nawait second()` } } as ToolCallItem["call"] }])
        expect((out[0] as Extract<TimelineItem, { kind: "work" }>).narration).toBeNull()
    })

    it("keeps the newest ten semantic activities and counts the earlier ones", () => {
        const out = foldWork([
            call("one", 10, { activities: [activity("a", 1), activity("b", 2), activity("c", 3), activity("d", 4), activity("e", 5), activity("f", 6)] }),
            call("two", 20, { activities: [activity("g", 7), activity("h", 8), activity("i", 9), activity("j", 10), activity("k", 11), activity("l", 12)] }),
        ] as TimelineItem[])
        const work = out[0] as Extract<TimelineItem, { kind: "work" }>
        expect(work.activities.map(row => row.id)).toEqual(["c", "d", "e", "f", "g", "h", "i", "j", "k", "l"])
        expect(work.activityCount).toBe(12)
    })

    it("keeps a long-running activity visible after its creating script settles", () => {
        const running: ActivityRow = { id: "deploy", seq: 1, activity: "proc:spawn", phase: "declared", data: { command: "arc deploy axon" } }
        const settled = Array.from({ length: 10 }, (_, index) => activity(`read-${index}`, index + 2))
        const out = foldWork([call("spawn", 10, { activities: [running] }), call("later", 20, { activities: settled })] as TimelineItem[])
        const work = out[0] as Extract<TimelineItem, { kind: "work" }>

        expect(work.hasPendingActivity).toBe(true)
        expect(work.activities.map(row => row.id)).toEqual(["deploy", ...settled.slice(1).map(row => row.id)])
    })

    it("breaks at ordinary timeline content", () => {
        const message = { kind: "entry", entry: { time: { seq: 15 } } } as unknown as TimelineItem
        expect(foldWork([call("one", 10), message, call("two", 20)]).map(item => item.kind)).toEqual(["work", "entry", "work"])
    })

    it("keeps a thrown script inside the work row", () => {
        const failed = call("failed", 20)
        failed.result = { data: { error: { message: "Parse error" } } } as ToolCallItem["result"]
        const out = foldWork([call("one", 10), failed, call("two", 30)])
        expect(out.map(item => item.kind)).toEqual(["work"])
    })

    it("leaves policy denials visible in their full diagnostic card", () => {
        const out = foldWork([call("one", 10), call("denied", 20, { denied: true }), call("two", 30)])
        expect(out.map(item => item.kind)).toEqual(["work", "tool-call", "work"])
    })
})
