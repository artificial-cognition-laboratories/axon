import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Attachments } from "@arcforge/session"
import type { EscalationHandler } from "@arcforge/platform/build/runtime"
import type { AxonSessionEvent, EngineCapability, EngineEffort, EngineSelection } from "@arcforge/types"
import { Carrying, Conversations, type Picture, type Unfinished } from "../../src/conversations/index"
import type { Place } from "../../src/launcher/index"
import { stand } from "../setup/launched"

/** What the domain decides, on a stand-in launcher: a real agent is in tests/full/conversations.test.ts. */
function setup(idleMs = 10_000, mode: "invocation" | "continuous" = "invocation", kept = new Map<string, Unfinished>()) {
    const alive = new Set<string>()
    const said: string[] = []
    const shown: number[] = []
    const preferred: string[] = []
    const minds = new Map<string, ReturnType<typeof engines>>()
    /** What each session's log holds, which outlives the agent. */
    const logs = new Map<string, AxonSessionEvent[]>()
    const launches: string[] = []
    const gone = new Set<() => void>()
    const places = new Map<string, Place>()
    /** Worlds nobody can get back into. */
    const closed = new Set<string>()
    const connected: (string | null | undefined)[] = []
    /** The folder each start was given, and whether it was a new one for its session. */
    const folders: string[] = []
    let settled = false
    let handler: EscalationHandler | null = null
    const escalations = { handle(next: EscalationHandler) { handler = next; return () => {} }, attached: true, ask: () => null,
        decide: async (context: { agent: string; sessionId: string }, call: { id: string; fn: string }) => (await handler!({ id: `r-${call.id}`, call: call.id, agent: context.agent, sessionId: context.sessionId, fn: call.fn, subject: call.fn })).allow }
    const tell = new Map<string, (type: string, event: unknown) => void>()
    let fail: Error | null = null
    const stopped: string[] = []
    const sights: string[] = []
    /** A turn ends at once, unless the test holds it. */
    let turn = { promise: Promise.resolve() as Promise<unknown>, resolve: () => {} }
    const conversations = Conversations({
        stopped: session => { stopped.push(session) },
        idleMs: idleMs,
        machine: { running: session => alive.has(session), watch: listener => { gone.add(listener); return () => { gone.delete(listener) } } },
        places: { of: session => places.get(session) ?? null, keep: (session, place) => { places.set(session, place) }, forget: session => { places.delete(session) } },
        unfinished: { of: session => kept.get(session) ?? null, keep: work => { kept.set(work.session, structuredClone(work)) }, forget: session => { kept.delete(session) } },
        doors: { ready: async asked => { if (closed.has(asked)) throw new Error("there is no such world"); return { asked: asked, world: asked } }, again: async place => { if (closed.has(place.world)) throw new Error("it is closed"); return place } },
        launcher: {
            undisturbed: (_root, work) => work(),
            relocatable: async () => { if (settled) throw new Error("it stays") },
            escalations: async () => escalations,
            prefer: async (agent, model) => { preferred.push(`${agent} ${model}`) },
            async launch(agent, input = {}) {
                const session = input.session!
                launches.push(session)
                connected.push(input.connect)
                folders.push(input.relocate !== undefined ? `to ${input.relocate}` : input.workspace ?? "")
                await Bun.sleep(1)
                if (fail) throw fail
                alive.add(session)
                const mind = engines()
                minds.set(session, mind)
                const log = logs.get(session) ?? []
                logs.set(session, log)
                const still = stand({ root: agent, mode: mode, ...(input.relocate ?? input.workspace ? { workspace: input.relocate ?? input.workspace! } : {}) })
                const hear = ({ content, stimuli }: { content?: unknown; stimuli?: unknown[] }) => { said.push(String(content)); shown.push(stimuli?.length ?? 0) }
                return {
                    ...still,
                    engines: mind,
                    record: { ...still.record, log: log, commit: async (type, data) => { log.push({ type: type, data: data, time: { ms: 0, seq: log.length } } as unknown as AxonSessionEvent) } },
                    session: session, name: agent,
                    link: { ...still.link, request: async input => { hear(input as { content?: unknown }); await turn.promise; return { ok: true } }, ingest: async input => hear(input), sense: async ({ channel }) => { sights.push(channel) } },
                    bus: { onAny: handler => { tell.set(session, handler); return () => { tell.delete(session) } } },
                    stop: async () => { alive.delete(session) },
                }
            },
        },
    })
    stops.push(() => conversations.dispose())
    const holdTurn = () => { const next = Promise.withResolvers<void>(); turn = next; return () => next.resolve() }
    return { kept, holdTurn, conversations, stopped, sights, closed, connected, folders, settle: () => { settled = true }, places, gone, alive, said, shown, preferred, minds, logs, launches, tell, failing: (error: Error | null) => { fail = error } }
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
        withhold: pin => { current = { ...model(pin.slice(2)), provider: "p" } },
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
        expect(await conversations.list()).toMatchObject([{ session: "one", booting: false }])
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

    test("one with something in the background is not stopped until that is done", async () => {
        const { conversations, alive, tell } = setup(30)
        await conversations.open(A)
        tell.get("one")!("axon:background", { data: { running: 1 } })
        await Bun.sleep(120)
        expect([...alive]).toEqual(["one"])
        tell.get("one")!("axon:background", { data: { running: 0 } })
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

    test("a picture said from a terminal is kept with the session before its words are said", async () => {
        const { conversations, said } = setup()
        const agent = await mkdtemp(join(tmpdir(), "pictures-"))
        try {
            const kept = Attachments({ root: agent, sessionId: "one" })
            await conversations.open({ agent: agent, session: "one" })
            const uri = `data:image/png;base64,${Buffer.from("a picture").toString("base64")}`
            await conversations.tell({ session: "one", message: { content: ["look at [Image #1] "], stimuli: [{ type: "cognet:stimulus:visual", data: { channel: "terminal", kind: "image", caption: "[Image #1]", ref: { uri: uri, mime: "image/png", bytes: 9 } } }] } })
            await conversations.tell({ session: "one", message: { content: ["thanks"], stimuli: [] } })
            const [message, ...rest] = await kept.list()
            expect(rest).toEqual([])
            expect(message).toMatchObject({ words: "look at [Image #1]", attachments: [{ mime: "image/png", bytes: 9 }] })
            expect(await readFile(message!.attachments[0]!.path, "utf8")).toBe("a picture")
            expect(said).toHaveLength(2)
        } finally {
            await rm(agent, { recursive: true })
        }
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
        const { conversations, logs, minds, said } = setup()
        await expect(conversations.rethink({ ...A, model: "p:gone" })).rejects.toThrow("p:gone")
        expect((await conversations.thinking(A)).model?.pin).toBe("p:a")

        logs.set("two", [{ type: "axon:model:complete", data: { name: "p:gone", changed: true, dropped: [] }, time: { ms: 0, seq: 0 } } as unknown as AxonSessionEvent])
        await conversations.say({ agent: "/b", session: "two", text: "hello" })
        expect(said).toEqual(["hello"])
        expect(logs.get("two")!.at(-1)!.type).toBe("axon:model:failed")
        // Not moved to what its config names: it waits to be given another.
        expect(minds.get("two")!.get("main").binding.capability.id).toBe("gone")
    })

    test("one sent into a world stays while it is quiet, and goes with the world", async () => {
        const { conversations, alive, connected, places } = setup(30)
        const place = { asked: "terra://localhost:30000", world: "world://localhost/terraverse/home" }
        const { session } = await conversations.send({ agent: "/terry", place: place })
        expect(connected).toEqual([place.world])
        expect(places.get(session)).toEqual(place)
        expect(await conversations.list()).toMatchObject([{ session: session, booting: false }])
        await Bun.sleep(120)
        expect(alive.has(session)).toBe(true)
        conversations.left("world://localhost/terraverse/another")
        expect(alive.has(session)).toBe(true)
        conversations.left(place.world)
        await Bun.sleep(5)
        expect(alive.has(session)).toBe(false)
    })

    test("one is sent into a world as it is, and out of it, in the same session", async () => {
        const { conversations, launches, connected, places, alive, said } = setup(30)
        await conversations.say({ ...A, text: "hello" })
        const following: string[] = []
        const over = (async () => { for await (const { kind } of conversations.attach({ ...A, attachment: "tui", following: "all" })) following.push(kind) })()
        await Bun.sleep(5)
        expect(await conversations.world("one")).toBeNull()

        expect(await conversations.move({ ...A, to: "world://localhost/terraverse/home" })).toBe("world://localhost/terraverse/home")
        expect(launches).toEqual(["one", "one"])
        expect(connected).toEqual([undefined, "world://localhost/terraverse/home"])
        expect(await conversations.world("one")).toBe("world://localhost/terraverse/home")
        // Cut rather than closed: whoever has it open comes back to it.
        await over
        expect(following).not.toContain("closed")
        await conversations.say({ ...A, text: "still you?" })
        expect(said).toEqual(["hello", "still you?"])
        await Bun.sleep(120)
        expect(alive.has("one")).toBe(true)
        // Sent where it is already: nothing to do.
        await conversations.move({ ...A, to: "world://localhost/terraverse/home" })
        expect(launches.length).toBe(2)

        expect(await conversations.move({ ...A, to: null })).toBeNull()
        expect(connected.at(-1)).toBeNull()
        expect(places.size).toBe(0)
        // In no world, it's as any other: left alone, it stops.
        await Bun.sleep(120)
        expect(alive.has("one")).toBe(false)
    })

    test("a world that can't be gone into, or an agent that won't start there, leaves it where it was", async () => {
        const { conversations, launches, closed, places, failing } = setup()
        await conversations.move({ ...A, to: "world://localhost/terraverse/home" })
        closed.add("world://localhost/terraverse/gone")
        await expect(conversations.move({ ...A, to: "world://localhost/terraverse/gone" })).rejects.toThrow("no such world")
        expect(launches.length).toBe(1)
        failing(new Error("no such tool"))
        await expect(conversations.move({ ...A, to: "world://localhost/terraverse/other" })).rejects.toThrow("no such tool")
        expect(places.get("one")?.world).toBe("world://localhost/terraverse/home")
        failing(null)
        await conversations.say({ ...A, text: "back?" })
        expect(await conversations.world("one")).toBe("world://localhost/terraverse/home")
    })

    test("one nobody has spoken to is put to work in another folder, and started there from then on", async () => {
        const { conversations, folders, alive, settle } = setup()
        await conversations.open({ ...A, workspace: "/work" })
        await conversations.relocate({ ...A, to: "/work" })
        expect(folders).toEqual(["/work"])
        await conversations.relocate({ ...A, to: "/other" })
        expect(folders).toEqual(["/work", "to /other"])
        expect(alive.has("one")).toBe(true)
        // Sent into a world, it still works there.
        await conversations.move({ ...A, to: "world://localhost/terraverse/home" })
        expect(folders.at(-1)).toBe("/other")
        // What stands in the way is found out before it is stopped.
        settle()
        await expect(conversations.relocate({ ...A, to: "/third" })).rejects.toThrow("it stays")
        expect(folders.length).toBe(3)
        expect(alive.has("one")).toBe(true)
    })

    test("a mind on its own clock can be put in another folder while it thinks: only words settle it", async () => {
        const { conversations, folders, tell, settle } = setup(undefined, "continuous")
        await conversations.open({ ...A, workspace: "/work" })
        tell.get("one")!("cognet:activity", { data: { working: ["think"] } })
        await conversations.relocate({ ...A, to: "/other" })
        expect(folders).toEqual(["/work", "to /other"])
        settle()
        await expect(conversations.relocate({ ...A, to: "/third" })).rejects.toThrow("it stays")
    })

    test("one a terminal sent somewhere is out of there once it's moved", async () => {
        const { conversations } = setup()
        const leaving = new AbortController()
        const following = (async () => { for await (const _ of conversations.attach({ ...A, attachment: "tui", following: "all", env: { AXON_CONNECT: "world://localhost/terraverse/first" } }, leaving.signal)) { /* only to start it */ } })()
        await conversations.thinking(A)
        expect(await conversations.world("one")).toBe("world://localhost/terraverse/first")
        await conversations.move({ ...A, to: null })
        expect(await conversations.world("one")).toBeNull()
        leaving.abort()
        await following
    })

    test("spoken to afterwards it goes back to its world, or says that is closed", async () => {
        const { conversations, connected, closed, said } = setup()
        const place = { asked: "terra://localhost:30000", world: "world://localhost/terraverse/home" }
        const { session } = await conversations.send({ agent: "/terry", place: place })
        await conversations.close(session)
        await conversations.say({ agent: "/terry", session: session, text: "come back" })
        expect(connected).toEqual([place.world, place.world])
        expect(said).toEqual(["come back"])
        await conversations.close(session)
        closed.add(place.world)
        await expect(conversations.say({ agent: "/terry", session: session, text: "anyone?" })).rejects.toThrow("it is closed")
    })
})

describe("what was broken off", () => {
    const LIMIT = (until: number | null) => ({ data: { error: { code: "AX-PROVIDER-009", context: until === null ? {} : { resetsAt: until } } } })
    /** The same machine, with the next daemon on it. */
    function after(kept: Map<string, Unfinished>, { now = Date.now, allowed = true }: { now?: () => number; allowed?: boolean } = {}) {
        const next = setup(10_000, "invocation", kept)
        const store = { of: (session: string) => kept.get(session) ?? null, list: () => [...kept.values()], keep: (work: Unfinished) => { kept.set(work.session, work) }, forget: (session: string) => { kept.delete(session) } }
        const carrying = Carrying({ conversations: next.conversations, store: store, allowed: () => allowed, now: now, settleMs: 1, apartMs: 0 })
        stops.push(() => carrying.dispose())
        return { ...next, carrying }
    }
    async function cutOff(kept = new Map<string, Unfinished>()) {
        const first = setup(10_000, "invocation", kept)
        first.holdTurn()
        void first.conversations.say({ ...A, text: "build it" })
        await Bun.sleep(10)
        await first.conversations.say({ ...A, text: "and test it" })
        first.conversations.dispose()
        return kept
    }

    test("a turn the daemon stopped in goes on with the next one, and what waited is still said", async () => {
        const kept = await cutOff()
        expect(kept.get("one")).toMatchObject({ why: "cut", ask: false, queued: [{ content: ["and test it"] }] })
        const { carrying, said, kept: left } = after(kept)
        carrying.start()
        await Bun.sleep(40)
        expect(said).toHaveLength(2)
        expect(said[0]).toContain("daemon stopped while you were working")
        expect(said[1]).toBe("and test it")
        expect(left.size).toBe(0)
    })

    test("cut off again while it went on, it waits for a person", async () => {
        const kept = await cutOff()
        const second = after(kept)
        second.holdTurn()
        second.carrying.start()
        await Bun.sleep(30)
        second.conversations.dispose()
        second.carrying.dispose()
        expect(kept.get("one")).toMatchObject({ why: "cut", ask: true })
        const third = after(kept)
        third.carrying.start()
        await Bun.sleep(30)
        expect(third.said).toEqual([])
        expect(await third.carrying.of("one")).toMatchObject({ why: "cut", by: null })
        expect(await third.carrying.resume("one")).toBe(true)
        expect(third.said[0]).toContain("daemon stopped")
    })

    test("long after, or told not to, it waits for a person; and what they say then comes after what waited", async () => {
        for (const late of [{ now: () => Date.now() + 2 * 3_600_000 }, { allowed: false }]) {
            const { carrying, conversations, said } = after(await cutOff(), late)
            carrying.start()
            await Bun.sleep(20)
            expect(said).toEqual([])
            await conversations.say({ ...A, text: "never mind, do this" })
            await Bun.sleep(5)
            expect(said).toEqual(["and test it", "never mind, do this"])
        }
    })

    test("one a surface came back to first still goes on", async () => {
        const { carrying, conversations, said } = after(await cutOff())
        await conversations.open(A)
        carrying.start()
        await Bun.sleep(30)
        expect(said[0]).toContain("daemon stopped")
    })

    test("a turn that ended, was stopped, or whose agent was shut down leaves nothing", async () => {
        for (const how of ["ends", "stopped", "closed"]) {
            const { conversations, holdTurn, kept } = setup()
            const end = holdTurn()
            void conversations.say({ ...A, text: "go" })
            await Bun.sleep(10)
            expect(kept.size).toBe(1)
            if (how === "closed") await conversations.close("one")
            if (how === "stopped") await conversations.interrupt("one")
            end()
            await Bun.sleep(5)
            expect(kept.size).toBe(0)
        }
    })

    test("out of its plan, it goes on once that resets, and not before", async () => {
        let clock = Date.now()
        const until = clock + 3_600_000
        const kept = new Map<string, Unfinished>()
        const one = after(kept, { now: () => clock })
        const end = one.holdTurn()
        void one.conversations.say({ ...A, text: "go" })
        await Bun.sleep(10)
        one.tell.get("one")!("axon:error", LIMIT(until))
        end()
        await Bun.sleep(5)
        expect(kept.get("one")).toMatchObject({ why: "limit", until: until, ask: false })
        expect((await one.carrying.of("one"))!.by).toBeGreaterThan(until)
        one.carrying.start()
        await Bun.sleep(20)
        expect(one.said).toEqual(["go"])
        one.carrying.dispose()
        clock = until + 60_000
        const later = after(kept, { now: () => clock })
        later.carrying.start()
        await Bun.sleep(30)
        expect(later.said[0]).toContain("usage limit")
        expect(kept.size).toBe(0)
    })

    test("out of its plan with no word of when it resets, or told not to, it does not go on by itself", async () => {
        const { carrying, conversations, holdTurn, tell } = after(new Map())
        const end = holdTurn()
        void conversations.say({ ...A, text: "go" })
        await Bun.sleep(10)
        tell.get("one")!("axon:error", LIMIT(null))
        end()
        await Bun.sleep(5)
        expect(await carrying.of("one")).toMatchObject({ why: "limit", until: null, by: null })
    })

    test("a mind on its own clock is followed only if it takes turns, and what its model had not read is told again", async () => {
        for (const holds of [true, false]) {
            const kept = new Map<string, Unfinished>()
            const { conversations, tell } = setup(10_000, "continuous", kept)
            await conversations.open(A)
            const hear = tell.get("one")!
            hear("cognet:schedule:declare", { data: { systems: [{ holds: holds }] } })
            hear("cognet:stimulus:text", { time: { ms: 1, seq: 1 }, data: { channel: "terminal", content: "first" } })
            hear("cognet:activity", { data: { working: ["say"] } })
            hear("cognet:taken", { data: { seqs: [1] } })
            hear("cognet:stimulus:text", { time: { ms: 2, seq: 2 }, data: { channel: "terminal", content: "second" } })
            conversations.dispose()
            expect(kept.size).toBe(holds ? 1 : 0)
            if (!holds) continue
            expect(kept.get("one")!.unread).toEqual(["second"])
            const next = after(kept)
            next.carrying.start()
            await Bun.sleep(30)
            expect(next.said[0]).toContain("may not have reached you:\n\nsecond")
        }
    })
})

describe("what an agent is shown", () => {
    const sight = { session: "s", channel: "/screen", mime: "image/jpeg", data: "", sensed: 1 }

    test("reaches it while it is up, and is refused without a fault while it is not", async () => {
        const { conversations, sights, said } = setup()
        expect(await conversations.sense(sight)).toBe(false)
        const opening = conversations.open({ agent: "/a", session: "s" })
        expect(await conversations.sense(sight)).toBe(false)
        await opening
        expect(await conversations.sense(sight)).toBe(true)
        expect(sights).toEqual(["/screen"])
        expect(said).toEqual([])
    })

    test("is told of its end when it stops, and not when it only starts again somewhere else", async () => {
        const { conversations, stopped } = setup()
        await conversations.open({ agent: "/a", session: "s" })
        await conversations.move({ agent: "/a", session: "s", to: "world://here" })
        expect(stopped).toEqual([])
        await conversations.close("s")
        expect(stopped).toEqual(["s"])
    })
})
