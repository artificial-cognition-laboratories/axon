import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { EnginesT } from "@arcforge/engines/catalogue"
import type { AxonBlueprint, AxonConverseDriver, AxonEngineDriver, AxonEngineRequest, ConverseBrief, ConverseHappened, ConverseHost } from "@arcforge/types"
import { Conversations, type ConversationsT } from "../../../src/runtime/converse/conversations"
import { Held } from "../../../src/runtime/converse/held"
import { Loop } from "../../../src/runtime/converse/loop"

/** A conversation held here, with a model that only ever answers what it is sent — and one passed between models. */

const folders: string[] = []
/** Conversations still open: closed first, so nothing is still being written to a folder as it goes. */
const open: ConversationsT[] = []
afterEach(async () => {
    for (const held of open.splice(0)) await held.close()
    for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true })
})

const HOST: ConverseHost = { cwd: "/", tools: true, effort: () => null, allow: async () => ({ allow: true }) }

type Answers = (request: AxonEngineRequest, at: number) => string | Promise<string>

/** A model that answers by script, and remembers what it was sent. */
function engine(answers: Answers, tokens?: number): AxonEngineDriver & { sent: AxonEngineRequest[] } {
    const sent: AxonEngineRequest[] = []
    return {
        sent: sent,
        async *stream(request) {
            sent.push({ ...request, messages: structuredClone(request.messages) })
            const text = await answers(request, sent.length - 1)
            request.signal?.throwIfAborted()
            for (const piece of text.match(/[\s\S]{1,5}/g) ?? []) yield { type: "text:delta", content: piece }
            yield { type: "done", response: { text: text, stopReason: "end", meta: { provider: "script", model: "m", durationMs: 1, ...(tokens ? { tokens: { in: tokens, out: 1, total: tokens + 1 } } : {}) } } }
        },
    }
}

async function talk(first: AxonConverseDriver, folder?: string) {
    const at = folder ?? await mkdtemp(join(tmpdir(), "axon-loop-"))
    if (!folder) folders.push(at)
    let driver = first
    const lost: string[] = []
    /** Everything whoever keeps the record was told, in order. */
    const recorded: ConverseHappened[] = []
    const held = Conversations({ driver: () => driver, host: HOST, folder: at, watch: () => happened => { recorded.push(happened) }, lost: id => lost.push(id), failed: error => { throw error } })
    open.push(held)
    let heard = 0
    return {
        folder: at,
        held: held,
        lost: lost,
        recorded: recorded,
        use(next: AxonConverseDriver): void { driver = next },
        async open(brief: Record<string, unknown> = {}) { return await held.call("open", { brief: { instructions: "be brief", runs: true, ...brief } }) as { id: string; resumed: boolean } },
        say: (id: string, said: object) => held.call("say", { id: id, said: said }),
        /** Listen until the turn is over, running what is asked with `ran`. */
        async turn(id: string, ran: (code: string) => string | Promise<string> = code => code): Promise<ConverseHappened[]> {
            const all: ConverseHappened[] = []
            while (all.at(-1)?.kind !== "ended") {
                const got = await held.call("next", { id: id, heard: heard }) as { heard: number; happened: ConverseHappened[] }
                heard = got.heard
                all.push(...got.happened)
                for (const one of got.happened) if (one.kind === "run") await held.call("answer", { id: id, answer: { step: one.step, ok: true, text: await ran(one.text!) } })
            }
            return all
        },
    }
}

const words = (all: ConverseHappened[]) => all.filter(one => one.kind === "text").map(one => one.text).join("")
const contents = (request: AxonEngineRequest) => request.messages.slice(1).map(message => `${message.role}: ${typeof message.content === "string" ? message.content : message.content.map(part => part.type === "text" ? part.text : `<${part.ref.uri}>`).join("")}`)

describe("a model that holds no conversation", () => {
    test("has one: what it asks to run is run, and it goes on from the result", async () => {
        const model = engine((_, at) => ["Looking.\n<run>1 + 1</run> and it is 3", "It is 2."][at]!)
        const { open, say, turn } = await talk(Loop({ engine: model, sees: false }))
        const { id, resumed } = await open()
        expect(resumed).toBe(false)
        await say(id, { text: "add", ref: "r" })
        const all = await turn(id, () => "2")
        expect(all.map(one => one.kind)).toEqual(["said", "text", "run", "text", "ended"])
        expect(words(all)).toBe("Looking.\nIt is 2.")
        expect(all[0]).toMatchObject({ ref: "r", mark: "0" })
        expect(contents(model.sent[1]!)).toEqual(["user: add", "assistant: Looking.\n\n\n<run>\n1 + 1\n</run>", "user: <result>\n2\n</result>"])
        expect(model.sent[0]!.messages[0]!.content).toContain("be brief")
    })

    test("is shown pictures when it can see, and refuses them when it cannot", async () => {
        const picture = { mime: "image/png", data: "AQID" }
        const model = engine(() => "a cat")
        const seeing = await talk(Loop({ engine: model, sees: true }))
        const { id } = await seeing.open()
        await seeing.say(id, { text: "what is it", pictures: [picture] })
        await seeing.turn(id)
        expect(contents(model.sent[0]!)).toEqual(["user: <data:image/png;base64,AQID>what is it"])
        seeing.use(Loop({ engine: model, sees: false }))
        await expect(seeing.say(id, { text: "", pictures: [picture] })).rejects.toThrow()
        await seeing.say(id, { text: "and now" })
        await seeing.turn(id)
        expect(contents(model.sent[1]!)[0]).toBe("user: [a picture, which you cannot see]\n\nwhat is it")
    })

    test("answers what is said while it works, in the same turn", async () => {
        const gate = Promise.withResolvers<void>()
        const model = engine(async (_, at) => { if (at === 0) await gate.promise; return ["one", "two"][at]! })
        const { open, say, turn } = await talk(Loop({ engine: model, sees: false }))
        const { id } = await open()
        await say(id, { text: "first" })
        await say(id, { text: "second" })
        gate.resolve()
        const all = await turn(id)
        expect(words(all)).toBe("onetwo")
        expect(all.filter(one => one.kind === "ended")).toHaveLength(1)
    })

    test("stops when told to, waiting for code or for the model, and can be spoken to after", async () => {
        const model = engine((_, at) => at === 0 ? "<run>forever()</run>" : "still here")
        const { held, open, say, turn } = await talk(Loop({ engine: model, sees: false }))
        const { id } = await open()
        await say(id, { text: "go" })
        while (!(await held.call("next", { id: id, heard: 0 }) as { happened: ConverseHappened[] }).happened.some(one => one.kind === "run")) await Bun.sleep(1)
        await held.interrupt()
        const stopped = await held.call("next", { id: id, heard: 0 }) as { happened: ConverseHappened[] }
        expect(stopped.happened.at(-1)).toMatchObject({ kind: "ended", why: "interrupted" })
        await say(id, { text: "there?" })
        // The stopped turn is told again first: nothing has said it was heard.
        await turn(id).catch(() => {})
        await Bun.sleep(5)
        expect(contents(model.sent[1]!).at(-1)).toBe("user: go".replace("go", "[the person stopped you here]\n\nthere?"))
    })

    test("says why a turn failed, after trying again what may pass", async () => {
        const fault = (retryable: boolean) => Object.assign(new Error("busy"), { fault: { code: "RATE_LIMIT", message: "busy", provider: "p", retryable: retryable, retryAfterMs: 1 } })
        const passing = engine((_, at) => { if (at < 2) throw fault(true); return "made it" })
        const one = await talk(Loop({ engine: passing, sees: false }))
        const first = await one.open()
        await one.say(first.id, { text: "go" })
        expect(words(await one.turn(first.id))).toBe("made it")
        const failing = engine(() => { throw fault(false) })
        const two = await talk(Loop({ engine: failing, sees: false }))
        const second = await two.open()
        await two.say(second.id, { text: "go" })
        expect((await two.turn(second.id)).at(-1)).toMatchObject({ kind: "ended", why: "failed", text: "busy" })
        expect(failing.sent).toHaveLength(1)
    })

    test("sums up a conversation it has outgrown, and goes on from the summary", async () => {
        const summing = (request: AxonEngineRequest) => JSON.stringify(request.messages.at(-1)).includes("Sum up the conversation")
        const model = engine(request => summing(request) ? "they said a lot" : "ok")
        const { folder, held, open, say, turn, recorded } = await talk(Loop({ engine: model, window: 1_000, sees: false }))
        const { id } = await open()
        for (const text of ["a".repeat(2_000), "b".repeat(2_000), "and now?"]) {
            await say(id, { text: text })
            const all = await turn(id)
            // The machine's business, not the mind's.
            expect(all.some(one => one.kind === "summary" || one.kind === "compacting" || one.kind === "compacted")).toBe(false)
        }
        // It is on the record, though: begun, then done, and smaller after.
        const compaction = recorded.filter(one => one.kind === "compacting" || one.kind === "compacted")
        expect(compaction.map(one => one.kind)).toEqual(["compacting", "compacted"])
        expect(compaction[1]!.after!).toBeLessThan(compaction[1]!.before!)
        const last = contents(model.sent.at(-1)!)
        expect(last[0]).toContain("they said a lot")
        expect(last.join()).not.toContain("aaa")
        expect(last.at(-1)).toEndWith("and now?")
        await held.close()

        // And the same from the file, in another process.
        const after = await talk(Loop({ engine: model, window: 1_000, sees: false }), folder)
        expect(await after.open({ resume: id })).toEqual({ id: id, resumed: true })
        await after.say(id, { text: "still?" })
        await after.turn(id)
        expect(contents(model.sent.at(-1)!).slice(0, last.length - 1)).toEqual(last.slice(0, -1))
    })
})

describe("a conversation passed between models", () => {
    /** One with a store of its own, that notes how it was opened. */
    function keeper(name: string, has: Set<string> = new Set()): AxonConverseDriver & { opened: Array<{ resume?: string; missed: number }> } {
        const opened: Array<{ resume?: string; missed: number }> = []
        return {
            opened: opened,
            kind: "converse", steers: true, sees: true, keeps: name,
            async open(brief: ConverseBrief, _host, tell) {
                opened.push({ ...(brief.resume !== undefined ? { resume: brief.resume } : {}), missed: brief.past.missed.length })
                const resumed = brief.resume !== undefined && has.has(brief.resume)
                const id = resumed ? brief.resume! : `${name}-${opened.length}`
                has.add(id)
                return {
                    id: id, resumed: resumed,
                    async say(said) { tell({ kind: "said", mark: "x" }); tell({ kind: "text", text: `${name} heard ${said.text}` }); tell({ kind: "ended", why: "done" }) },
                    async answer() {}, async interrupt() {}, background: async () => false, async close() {},
                }
            },
        }
    }

    test("each goes on from where the last left it, and one that had it before is told only what it missed", async () => {
        const claude = keeper("claude")
        const model = engine(() => "loop here")
        const { open, say, turn, use, lost } = await talk(claude)
        const { id } = await open()
        await say(id, { text: "one" })
        await turn(id)
        use(Loop({ engine: model, sees: false }))
        await say(id, { text: "two" })
        await turn(id)
        expect(contents(model.sent[0]!)).toEqual(["user: one", "assistant: claude heard one", "user: two"])
        use(claude)
        await say(id, { text: "three" })
        await turn(id)
        expect(claude.opened).toEqual([{ missed: 0 }, { resume: "claude-1", missed: 3 }])
        expect(lost).toEqual([])
    })

    test("one whose store has lost it is told the whole of it", async () => {
        const has = new Set<string>()
        const claude = keeper("claude", has)
        const { folder, held, open, say, turn } = await talk(claude)
        const { id } = await open()
        await say(id, { text: "one" })
        await turn(id)
        await held.close()
        has.clear()
        const after = await talk(claude, folder)
        expect(await after.open({ resume: id })).toEqual({ id: id, resumed: true })
        expect(claude.opened.at(-1)).toEqual({ missed: 3 })
        expect(after.lost).toEqual([])
    })

    test("one from before transcripts were kept is gone on with by its own name, or said to be lost", async () => {
        const kept = await talk(keeper("claude", new Set(["old"])))
        expect(await kept.open({ resume: "old" })).toEqual({ id: "old", resumed: true })
        const gone = await talk(keeper("claude"))
        expect((await gone.open({ resume: "old" })).resumed).toBe(false)
        expect(gone.lost).toEqual(["old"])
    })

    test("an id is never a path", async () => {
        const { open } = await talk(keeper("claude"))
        await expect(open({ resume: "../../etc" })).rejects.toThrow()
    })
})

describe("a model that asks by calling", () => {
    test("has its calls run, and each is answered straight after the reply that made it", async () => {
        const sent: AxonEngineRequest[] = []
        const model: AxonEngineDriver = {
            calls: true,
            async *stream(request) {
                sent.push({ ...request, messages: structuredClone(request.messages) })
                const meta = { provider: "script", model: "m", durationMs: 1 }
                if (sent.length > 1) {
                    yield { type: "text:delta", content: "both" }
                    yield { type: "done", response: { text: "both", stopReason: "end", meta: meta } }
                    return
                }
                yield { type: "text:delta", content: "Looking at `<run>`." }
                yield { type: "done", response: { text: "", stopReason: "end", meta: meta, replay: "as it was", calls: [{ id: "a", name: "run", input: `{"code":"one()"}` }, { id: "b", name: "walk", input: "{}" }] } }
            },
        }
        const { open, say, turn, use } = await talk(Loop({ engine: model, sees: false }))
        const { id } = await open()
        await say(id, { text: "go" })
        const ran: string[] = []
        await turn(id, code => { ran.push(code); return `r${ran.length}` })
        expect(ran[0]).toBe("one()")
        expect(ran[1]).toContain("there is no tool walk")
        expect(sent[0]!.tools).toHaveLength(1)
        expect(sent[0]!.messages[0]!.content).toBe("be brief")
        expect(sent[1]!.messages.slice(1)).toEqual([
            { role: "user", content: "go" },
            { role: "assistant", content: "", replay: "as it was" },
            { role: "user", content: "", results: [{ id: "a", name: "run", ok: true, text: "r1" }, { id: "b", name: "walk", ok: true, text: "r2" }] },
        ])

        // To a model that was not there, the same is told in words.
        const other = engine(() => "ok")
        use(Loop({ engine: Object.assign(other, { calls: true }), sees: false }))
        await say(id, { text: "and?" })
        await turn(id)
        expect(contents(other.sent[0]!)[2]).toContain(`<earlier-step tool="run">\none()`)
    })
})

describe("a use with its model's own tools off", () => {
    test("has a model that is offered none and refused any, where the policy would have allowed them", async () => {
        const folder = await mkdtemp(join(tmpdir(), "axon-held-"))
        folders.push(folder)
        const hosts: ConverseHost[] = []
        const driver: AxonConverseDriver = {
            kind: "converse", steers: true, sees: false, keeps: null,
            async open(_brief, host) {
                hosts.push(host)
                return { id: "x", resumed: false, say: async () => {}, answer: async () => {}, interrupt: async () => {}, close: async () => {} }
            },
        }
        const engines = { get: () => ({ driver: driver, binding: { capability: { provider: "p", id: "m", in: ["text"] } } }) } as unknown as EnginesT
        const blueprint = { cognet: { uses: { main: { interface: "converse@1", tools: false }, other: { interface: "converse@1" } } }, paths: { root: folder, data: "data" } } as unknown as AxonBlueprint
        const oversight = { host: HOST, watch: () => () => {}, lost: () => {}, failed: (error: unknown) => { throw error } }
        for (const role of ["main", "other"]) await Held({ engines: engines, role: role, blueprint: blueprint, oversight: oversight }).call("open", { brief: { instructions: "" } })
        const [without, having] = hosts
        expect([without!.tools, having!.tools]).toEqual([false, true])
        const step = { id: "1", tool: "Bash", input: { command: "ls" } }
        expect((await without!.allow(step, new AbortController().signal)).allow).toBe(false)
        expect((await having!.allow(step, new AbortController().signal)).allow).toBe(true)
    })
})

describe("a reply that arrives empty", () => {
    test("is asked for again, told that it did", async () => {
        const model = engine((_request, at) => {
            if (at === 0) throw Object.assign(new Error("empty"), { fault: { code: "EMPTY_RESPONSE", message: "empty", retryable: true, provider: "p" } })
            return "here"
        })
        const { open, say, turn } = await talk(Loop({ engine: model, sees: false }))
        const { id } = await open()
        await say(id, { text: "hello" })
        expect((await turn(id)).at(-1)).toMatchObject({ why: "done" })
        expect(contents(model.sent[1]!).at(-1)).toContain("arrived empty")
    })
})

test("whoever keeps the record is told what a conversation was opened with, and each thing said as it is taken in", async () => {
    const at = await mkdtemp(join(tmpdir(), "axon-loop-"))
    folders.push(at)
    const driver = Loop({ engine: engine(() => "ok"), sees: false })
    const seen: string[] = []
    const held = Conversations({ driver: () => driver, host: HOST, folder: at, lost: () => {}, failed: error => { throw error }, watch: brief => {
        seen.push(`opened: ${brief.instructions}`)
        return (happened, said) => { if (happened.kind === "said") seen.push(`said: ${said?.text}`) }
    } })
    const { id } = await held.call("open", { brief: { instructions: "be brief" } }) as { id: string }
    let heard = 0
    for (const text of ["one", "two"]) {
        await held.call("say", { id: id, said: { text: text } })
        for (let over = false; !over;) {
            const got = await held.call("next", { id: id, heard: heard }) as { heard: number; happened: ConverseHappened[] }
            heard = got.heard
            over = got.happened.some(one => one.kind === "ended")
        }
    }
    await held.close()
    expect(seen).toEqual(["opened: be brief", "said: one", "said: two"])
})
