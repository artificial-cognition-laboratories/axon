import { afterEach, describe, expect, test } from "bun:test"
import type { AxonSessionEvent, EngineCapability, EngineEffort, EngineSelection } from "@arcforge/types"
import { Conversations, type Picture } from "../../src/conversations/index"

/** What the domain decides, on a stand-in launcher: a real agent is in tests/full/conversations.test.ts. */
function setup(idleMs = 10_000) {
    const alive = new Set<string>()
    const said: string[] = []
    const shown: number[] = []
    const preferred: string[] = []
    const minds = new Map<string, ReturnType<typeof engines>>()
    /** What each session's log holds, which outlives the agent. */
    const logs = new Map<string, AxonSessionEvent[]>()
    const launches: string[] = []
    const tell = new Map<string, (type: string, event: unknown) => void>()
    let fail: Error | null = null
    const conversations = Conversations({
        idleMs: idleMs,
        running: session => alive.has(session),
        launcher: {
            escalations: () => { throw new Error("not asked in these tests") },
            prefer: async (agent, model) => { preferred.push(`${agent} ${model}`) },
            async launch(agent, input = {}) {
                const session = input.session!
                launches.push(session)
                await Bun.sleep(1)
                if (fail) throw fail
                alive.add(session)
                const mind = engines()
                minds.set(session, mind)
                const log = logs.get(session) ?? []
                logs.set(session, log)
                return {
                    engines: mind,
                    record: { log: log, commit: async (type, data) => { log.push({ type: type, data: data, time: { ms: 0, seq: log.length } } as unknown as AxonSessionEvent) } },
                    session: session, name: agent, root: agent,
                    link: { request: async () => ({ ok: true }), ingest: async ({ content, stimuli }) => { said.push(String(content)); shown.push(stimuli?.length ?? 0) }, interrupt: () => {} },
                    bus: { onAny: handler => { tell.set(session, handler); return () => { tell.delete(session) } } },
                    stop: async () => { alive.delete(session) },
                }
            },
        },
    })
    stops.push(() => conversations.dispose())
    return { conversations, alive, said, shown, preferred, minds, logs, launches, tell, failing: (error: Error | null) => { fail = error } }
}
/** An agent with two models to its name: one that can be asked to think harder, one that cannot. */
function engines(): EngineSelection {
    const model = (id: string, efforts?: EngineEffort[]): EngineCapability => ({ id: id, provider: "p", name: id.toUpperCase(), type: "generate", in: ["text"], out: ["text"], ...(efforts ? { efforts: efforts } : {}) })
    const all = [model("a"), model("b", ["low", "high"])]
    let current = all[0]!
    let effort: EngineEffort | null = null
    return {
        primary: "main",
        has: () => true,
        get: role => ({ binding: { role: role, requirement: { type: "generate", in: "text", out: "text" }, capability: current, slots: 1 } }),
        refresh: async () => {},
        select: pin => { const found = all.find(one => `p:${one.id}` === pin); if (found) current = found; return found ?? null },
        choices: async () => all,
        get effort() { return effort },
        think: next => { effort = next },
    }
}
const stops: (() => void)[] = []
afterEach(() => { for (const stop of stops.splice(0)) stop() })
const A = { agent: "/a", session: "one" }

describe("conversations", () => {
    test("speaking while it boots waits for the one boot", async () => {
        const { conversations, launches, said } = setup()
        const opening = conversations.open(A)
        expect(await conversations.list()).toEqual([{ session: "one", booting: true }])
        await Promise.all([opening, conversations.say({ ...A, text: "hello" })])
        expect(launches).toEqual(["one"])
        expect(said).toEqual(["hello"])
    })

    test("speaking to one that has gone starts it again", async () => {
        const { conversations, launches, alive, said } = setup()
        await conversations.open(A)
        alive.clear()
        expect(await conversations.list()).toEqual([])
        await conversations.say({ ...A, text: "still there?" })
        expect(launches).toEqual(["one", "one"])
        expect(said).toEqual(["still there?"])
    })

    test("a session another process runs is refused, not run twice", async () => {
        const { conversations, alive, launches } = setup()
        alive.add("one")
        await expect(conversations.open(A)).rejects.toThrow("another process")
        expect(launches).toEqual([])
    })

    test("one that could not start can be tried again", async () => {
        const { conversations, failing } = setup()
        failing(new Error("no such tool"))
        await expect(conversations.open(A)).rejects.toThrow("no such tool")
        expect(await conversations.list()).toEqual([])
        failing(null)
        await conversations.open(A)
        expect(await conversations.list()).toEqual([{ session: "one", booting: false }])
    })

    test("one left alone stops, and one at work does not", async () => {
        const { conversations, alive, tell } = setup(30)
        await conversations.open(A)
        await conversations.open({ agent: "/b", session: "two" })
        tell.get("two")!("kernel:run:start", { context: { runId: "r" } })
        // What it costs is sampled forever, and is not a sign of life.
        tell.get("one")!("axon:usage", {})
        await Bun.sleep(120)
        expect([...alive]).toEqual(["two"])
        tell.get("two")!("kernel:run:complete", { context: { runId: "r" } })
        await Bun.sleep(120)
        expect(alive.size).toBe(0)
    })

    test("an agent nobody is talking to is refused rather than left asking", async () => {
        const { conversations } = setup()
        expect(await conversations.decide({ agent: "a", sessionId: "a job's" }, { id: "1", fn: "shell.run:git", args: [], rule: "no-policy" })).toBe(false)
    })

    test("a picture goes with the words it was sent with", async () => {
        const { conversations, said, shown } = setup()
        const picture: Picture = { uri: "data:image/png;base64,AA==", mime: "image/png", bytes: 1 }
        await conversations.say({ ...A, text: "what is this? [Image #1]", pictures: [picture] })
        await conversations.say({ ...A, text: "thanks" })
        expect(said).toEqual(["what is this? [Image #1]", "thanks"])
        expect(shown).toEqual([1, 0])
    })

    test("a model is changed for the session, and comes back with it", async () => {
        const { conversations, minds, alive, preferred } = setup()
        expect((await conversations.thinking(A)).model?.pin).toBe("p:a")
        await conversations.rethink({ ...A, model: "p:b" })
        const changed = await conversations.rethink({ ...A, effort: "high" })
        expect([changed.model?.pin, changed.effort]).toEqual(["p:b", "high"])

        // A new process, and the same session.
        alive.clear()
        const again = await conversations.thinking(A)
        expect(minds.size).toBe(1)
        expect([again.model?.pin, again.effort]).toEqual(["p:b", "high"])
        // Another session of the same agent is not touched, and neither is its config.
        expect((await conversations.thinking({ agent: "/a", session: "two" })).model?.pin).toBe("p:a")
        expect(preferred).toEqual([])
        await conversations.prefer({ agent: "/a", model: "p:b" })
        expect(preferred).toEqual(["/a p:b"])
    })

    test("an effort the model has no such thing as is left to the model, and recorded so", async () => {
        const { conversations, logs } = setup()
        await conversations.rethink({ ...A, model: "p:b", effort: "high" })
        expect((await conversations.rethink({ ...A, effort: "max" })).effort).toBeNull()
        await conversations.rethink({ ...A, effort: "low" })
        const moved = await conversations.rethink({ ...A, model: "p:a" })
        expect([moved.model?.pin, moved.effort]).toEqual(["p:a", null])
        expect(logs.get("one")!.filter(event => event.type === "axon:model:complete").at(-1)!.data).toMatchObject({ name: "p:a", effort: null })
    })

    test("a model that is not to be had is refused, and one that has gone does not keep the agent down", async () => {
        const { conversations, logs, said } = setup()
        await expect(conversations.rethink({ ...A, model: "p:gone" })).rejects.toThrow("p:gone")
        expect((await conversations.thinking(A)).model?.pin).toBe("p:a")

        logs.set("two", [{ type: "axon:model:complete", data: { name: "p:gone", changed: true, dropped: [] }, time: { ms: 0, seq: 0 } } as unknown as AxonSessionEvent])
        await conversations.say({ agent: "/b", session: "two", text: "hello" })
        expect(said).toEqual(["hello"])
        expect(logs.get("two")!.at(-1)!.type).toBe("axon:model:failed")
    })
})
