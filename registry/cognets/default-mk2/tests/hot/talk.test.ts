import { describe, expect, test } from "bun:test"
import { stands } from "../../src/world/conversation/stands"
import { worked } from "../../src/world/work/worked"
import { spoken } from "../../src/motor/speak/spoken"

type Happened = Batch["happened"][number]

const delivery = (ref: string, seq: number, over: Partial<Delivery> = {}): Delivery => ({ ref: ref, seqs: [seq], id: "c1", opened: false, outcome: "said", ...over })
const batch = (happened: Happened[], over: Partial<Batch> = {}): Batch => ({ round: 1, heard: happened.length, happened: happened, gone: false, ...over })
const took = (ref: string): Happened => ({ kind: "said", ref: ref })
const ENDED: Happened = { kind: "ended", why: "done" }

describe("where a conversation stands", () => {
    test("a message is finished with when the turn that took it in ends", () => {
        const asked = stands(undefined, [delivery("a", 7)], [])
        expect(asked).toMatchObject({ id: "c1", working: true, settled: [] })
        const taken = stands(asked, [], [batch([took("a")])])
        expect(taken).toMatchObject({ working: true, settled: [] })
        expect(stands(taken, [], [batch([ENDED])])).toMatchObject({ working: false, settled: [7], owed: [], taken: [] })
    })

    test("a turn that ends before word of its message has landed still finishes it, once", () => {
        const early = stands(undefined, [], [batch([took("a"), ENDED])])
        expect(early.settled).toEqual([])
        const landed = stands(early, [delivery("a", 7)], [])
        expect(landed).toMatchObject({ working: false, settled: [7], over: [] })
        expect(stands(landed, [], []).settled).toEqual([])
    })

    test("a turn that failed gives up on its message, whichever is known of first", () => {
        const failed: Happened = { kind: "ended", why: "failed", text: "no" }
        expect(stands(undefined, [delivery("a", 7)], [batch([took("a"), failed])])).toMatchObject({ settled: [], failed: [7] })
        const early = stands(undefined, [], [batch([took("a"), failed])])
        expect(stands(early, [delivery("a", 7)], [])).toMatchObject({ settled: [], failed: [7], over: [] })
    })

    test("a message the turn did not take in is still owed when it ends", () => {
        const both = stands(undefined, [delivery("a", 1), delivery("b", 2)], [batch([took("a"), ENDED])])
        expect(both).toMatchObject({ working: true, settled: [1], owed: [{ ref: "b", seqs: [2] }] })
    })

    test("a message that could not be said is finished with, and the next opens the conversation again", () => {
        const open = stands(undefined, [delivery("a", 1)], [batch([took("a"), ENDED])])
        expect(stands(open, [delivery("b", 2, { id: "", outcome: "failed" })], [])).toMatchObject({ id: "", working: false, settled: [], failed: [2] })
        expect(stands(open, [delivery("b", 2, { id: "", outcome: "stopped" })], [])).toMatchObject({ id: "c1", working: false, settled: [2] })
    })

    test("nothing is left waiting on a conversation that is gone", () => {
        const asked = stands(undefined, [delivery("a", 1), delivery("b", 2)], [batch([took("a")])])
        expect(stands(asked, [], [batch([], { gone: true })])).toMatchObject({ id: "", working: false, settled: [], failed: [1, 2] })
    })

    test("a conversation opened again is heard from its beginning", () => {
        const open = stands(undefined, [], [batch([], { heard: 40 })])
        expect(stands(open, [delivery("a", 1, { opened: true })], []).heard).toBe(0)
    })
})

const step = (id: string, activity = "proc:exec", data: unknown = { command: "ls" }): Happened => ({ kind: "step", step: id, tool: "Bash", activity: activity, data: JSON.stringify(data) })
const result = (id: string, ok: boolean, text = ""): Happened => ({ kind: "result", step: id, ok: ok, text: text })

describe("the work of a turn", () => {
    test("a step still under way when its turn ends was stopped, and the next turn starts clean", () => {
        const ended = worked(undefined, [batch([step("1"), result("1", true), step("2"), ENDED])])
        expect(ended.steps.map(one => one.state)).toEqual(["done", "stopped"])
        expect(ended).toMatchObject({ stopped: ["2"], over: true })
        expect(worked(ended, [batch([step("3")])])).toMatchObject({ steps: [{ id: "3", state: "running" }], stopped: [], over: false })
    })

    test("each file it changed is named once; one it only read is not", () => {
        const did = [step("1", "file:read", { path: "a" }), step("2", "file:write", { path: "b" }), step("3", "file:patch", { path: "b" })]
        expect(worked(undefined, [batch(did)]).changed).toEqual(["b"])
    })
})

describe("what goes in the chat", () => {
    const say = (batches: Batch[], reply = "") => spoken({ reply: reply, work: worked(undefined, batches), batches: batches })
    const texts = (lines: ReturnType<typeof say>["lines"]) => lines.flatMap(line => line.type === "cognet:output:text" ? [line.data] : [])

    test("pieces of one reply share a name, across batches, until something else happens", () => {
        const first = say([batch([{ kind: "text", text: "Hel" }])])
        expect(first.reply).not.toBe("")
        const { reply, lines } = say([batch([{ kind: "text", text: "lo" }, step("1"), { kind: "text", text: "Done" }])], first.reply)
        const [rest, whole, next] = texts(lines)
        expect(rest!.chunk).toEqual({ of: first.reply })
        expect(whole!.chunk).toEqual({ of: first.reply, final: true })
        expect(next!.chunk!.of).toBe(reply)
        expect(reply).not.toBe(first.reply)
    })

    test("a step the turn ended without is told as stopped; a failed one says why", () => {
        const { lines } = say([batch([step("1"), result("1", false, "no such file"), step("2"), ENDED])])
        const results = lines.flatMap(line => line.type === "cognet:output:step:result" ? [line.data] : [])
        expect(results).toMatchObject([
            { for: "1", ok: false, error: { kind: "exception", message: "no such file" } },
            { for: "2", ok: false, error: { kind: "interrupt" } },
        ])
    })

    test("what a command printed is told, and what a file holds is not", () => {
        const { lines } = say([batch([step("1"), result("1", true, "a.ts"), step("2", "file:read", { path: "a.ts" }), result("2", true, "secret")])])
        expect(lines.flatMap(line => line.type === "cognet:output:step:result" ? [line.data.content] : [])).toEqual(["a.ts", ""])
    })
})
