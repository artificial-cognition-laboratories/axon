import { describe, expect, test } from "bun:test"
import type { AxonSessionT } from "@arcforge/session"
import type { ConverseEntry } from "@arcforge/types"
import { Turns } from "../../../src/runtime/converse/turns"

/** Only what Turns writes to: the lines, in order, and what was raised. */
function record(missed: ConverseEntry[] = []) {
    const lines: Array<{ type: string; data: Record<string, unknown>; span: string }> = []
    const raised: Array<{ code: string; message: string }> = []
    const session = {
        commit: async (type: string, data: Record<string, unknown>, ctx?: { spanId: string }) => { lines.push({ type: type, data: data, span: ctx?.spanId ?? "" }) },
        reportError: (error: { code: string; message: string }) => { raised.push(error) },
    } as unknown as AxonSessionT
    const turns = Turns({ session: session, brief: { instructions: "be brief", past: { entries: () => missed, missed: missed } }, serving: () => ({ provider: "claude", model: "haiku" }) })
    return { turns: turns, lines: lines, raised: raised }
}

describe("a conversation's turns on the record", () => {
    test("summing up what is old is on the record: begun, then done with how much it held either side", async () => {
        const { turns, lines, raised } = record()
        turns.watch({ kind: "said", ref: "a" })
        turns.watch({ kind: "compacting" })
        turns.watch({ kind: "compacted", before: 180_000, after: 24_000 })
        turns.watch({ kind: "ended", why: "done" })
        await Bun.sleep(1)
        const compaction = lines.filter(line => line.type.startsWith("axon:compact"))
        expect(compaction.map(line => line.type)).toEqual(["axon:compact:start", "axon:compact:complete"])
        expect(compaction[1]!.data).toMatchObject({ before: 180_000, after: 24_000 })
        expect(raised).toEqual([])
    })

    test("summing up cut off by the turn ending is recorded as failed, saying why", async () => {
        const { turns, lines } = record()
        turns.watch({ kind: "said", ref: "a" })
        turns.watch({ kind: "compacting" })
        turns.watch({ kind: "ended", why: "interrupted" })
        await Bun.sleep(1)
        const failed = lines.find(line => line.type === "axon:compact:failed")
        expect((failed!.data.error as Error).message).toBe("the turn was stopped while it was being summed up")
    })

    test("a turn is one engine call: begun when something is taken in, whole when it ends", async () => {
        const { turns, lines, raised } = record()
        turns.watch({ kind: "said", ref: "a" })
        turns.watch({ kind: "text", text: "Hel" })
        turns.watch({ kind: "said", ref: "b" })
        turns.watch({ kind: "text", text: "lo" })
        turns.watch({ kind: "usage", usage: { input: 10, output: 2, held: 12, window: 100 } })
        turns.watch({ kind: "ended", why: "done" })
        await Bun.sleep(1)
        expect(lines.map(line => line.type)).toEqual(["kernel:engine:start", "kernel:engine:complete"])
        expect(lines[0]!.span).toBe(lines[1]!.span)
        expect(lines[1]!.data).toMatchObject({ text: "Hello", stopReason: "end", meta: { tokens: { in: 10, out: 2, total: 12 }, context: { held: 12, window: 100 } } })
        expect(raised).toEqual([])
    })

    test("a turn that failed is recorded, and raised in the model's own words", async () => {
        const { turns, lines, raised } = record()
        turns.watch({ kind: "said", ref: "a" })
        turns.watch({ kind: "ended", why: "failed", text: "out of credit" })
        await Bun.sleep(1)
        expect(lines.at(-1)!.type).toBe("kernel:engine:failed")
        expect(raised).toMatchObject([{ code: "AX-PROVIDER-007", message: "out of credit" }])
    })

    test("a failure the provider named is raised as that, for a person to put right", async () => {
        const { turns, lines, raised } = record()
        turns.watch({ kind: "said", ref: "a" })
        turns.watch({ kind: "ended", why: "failed", text: "limit reached", fault: { code: "RATE_LIMIT", message: "limit reached", retryable: true, provider: "p" } })
        await Bun.sleep(1)
        expect(lines.at(-1)!.data).toMatchObject({ fault: { code: "RATE_LIMIT", provider: "claude", model: "haiku" } })
        expect(raised).toMatchObject([{ code: "AX-PROVIDER-003", message: "limit reached" }])
    })

    test("a turn the person stopped went no wrong", async () => {
        const { turns, lines, raised } = record()
        turns.watch({ kind: "said", ref: "a" })
        turns.watch({ kind: "ended", why: "interrupted" })
        await Bun.sleep(1)
        expect(lines.at(-1)).toMatchObject({ type: "kernel:engine:complete", data: { stopReason: "abort" } })
        expect(raised).toEqual([])
    })

    test("what the model was sent is recorded: its instructions once, and then only what is new", async () => {
        const { turns, lines } = record([{ kind: "said", text: "before" }, { kind: "text", text: "yes?" }])
        turns.watch({ kind: "said", ref: "a" }, { text: "hello", ref: "a" })
        turns.watch({ kind: "said", ref: "b" }, { text: "look", pictures: [{ mime: "image/png", data: "AAAA" }] })
        turns.watch({ kind: "ended", why: "done" })
        await Bun.sleep(1)
        turns.watch({ kind: "said", ref: "c" }, { text: "again" })
        turns.watch({ kind: "ended", why: "done" })
        await Bun.sleep(1)
        const sent = lines.filter(line => line.type === "kernel:engine:input")
        expect(sent.map(line => line.data.messages)).toEqual([
            [{ role: "system", content: "be brief" }, { role: "user", content: "before" }, { role: "assistant", content: "yes?" }, { role: "user", content: "hello" }],
            [{ role: "system", content: "be brief" }, { role: "user", content: "before" }, { role: "assistant", content: "yes?" }, { role: "user", content: "hello" }, { role: "user", content: "[a picture, image/png]\nlook" }],
            [{ role: "user", content: "again" }],
        ])
        expect(sent[0]!.span).toBe(lines[0]!.span)
        expect(sent[2]!.span).not.toBe(sent[0]!.span)
    })
})
