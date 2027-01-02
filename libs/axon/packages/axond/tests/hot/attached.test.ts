import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AxonSessionEvent } from "@arcforge/types"
import type { EscalationHandler, HeldRuntime } from "@arcforge/platform/build/runtime"
import { AxonDaemon } from "../../src/client"
import { Attached, Conversations } from "../../src/conversations/index"
import { Dispatch, Server, daemonPaths } from "../../src/control/index"
import { stand } from "../setup/launched"

/** Several clients on one agent, over the daemon's real socket. The agent is a stand-in whose turns end when a test says so. */
const stops: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const stop of stops.splice(0).reverse()) await stop() })

async function setup() {
    const root = await mkdtemp(join(tmpdir(), "axa-"))
    stops.push(() => rm(root, { recursive: true, force: true }))
    const alive = new Set<string>()
    const log: AxonSessionEvent[] = []
    const heard: string[] = []
    const hosts: (Record<string, string | undefined> | undefined)[] = []
    let listener: ((type: string, event: unknown) => void) | null = null
    let turn: ReturnType<typeof Promise.withResolvers<{ ok: boolean; interrupted?: boolean }>> | null = null
    let handler: EscalationHandler | null = null
    let stopping: Promise<void> | null = null

    /** The agent commits something: its log first, then everyone listening. */
    function commit(type: string, data: unknown): void {
        const event = { type: type, data: data, time: { ms: Date.now(), seq: log.length } } as unknown as AxonSessionEvent
        log.push(event)
        listener?.(type, event)
    }

    function daemon() {
        const conversations = Conversations({
            machine: { running: session => alive.has(session), watch: () => () => {} },
            places: { of: () => null, keep: () => {}, forget: () => {} },
            unfinished: { of: () => null, keep: () => {}, forget: () => {} },
            doors: { ready: async asked => ({ asked: asked, world: asked }), again: async place => place },
            launcher: {
                relocatable: async () => {},
            undisturbed: (_root, work) => work(),
                prefer: async () => {},
                escalations: async () => ({ handle(next: EscalationHandler) { handler = next; return () => {} }, attached: true, ask: () => null,
                    decide: async (context, call) => (await handler!({ id: "r", call: call.id, agent: context.agent, sessionId: context.sessionId, fn: call.fn, subject: "x" })).allow }),
                async launch(agent, input = {}) {
                    input.onProgress?.({ message: "starting" } as never)
                    hosts.push(input.host)
                    alive.add(input.session!)
                    const still = stand({ root: agent })
                    return {
                        ...still, name: "test", session: input.session!, engines: null,
                        record: { ...still.record, log: log, commit: async (type: string, data: unknown) => commit(type, data) } as never,
                        bus: { onAny: next => { listener = next; return () => { listener = null } } },
                        link: { ...still.link,
                            run: async code => ({ ok: true, value: code }) as never,
                            request: async input => {
                                const { content } = input as { content: string[] }
                                heard.push(content.join(" / "))
                                turn = Promise.withResolvers()
                                commit("cognet:stimulus:text", { content: content })
                                return turn.promise
                            },
                            ingest: async ({ content }) => { heard.push(`+${String(content)}`) },
                            interrupt: () => { turn?.resolve({ ok: true, interrupted: true }) },
                        },
                        stop: async () => { await stopping; alive.delete(input.session!) },
                    }
                },
            },
        })
        const server = Server({ paths: daemonPaths(root), dispatch: Dispatch({ domains: { conversations: conversations } }), tunnel: async () => null })
        server.listen()
        const stop = async () => { conversations.dispose(); await server.close(); alive.clear(); listener = null }
        return { conversations, stop }
    }

    let running = daemon()
    stops.push(() => running.stop())
    const asked: { who: string; id: string; signal: AbortSignal; answer: (allow: boolean) => void }[] = []
    const open = async (who = "someone"): Promise<HeldRuntime> => {
        const agent = await Attached({
            daemon: AxonDaemon({ root: root }), root: "/a", session: "one", workspace: "/work",
            ask: (request, signal) => new Promise(resolve => { asked.push({ who: who, id: request.id, signal: signal, answer: allow => resolve({ allow: allow, always: false }) }) }),
        })
        stops.push(() => agent.leave("detach"))
        return agent
    }
    async function until(what: () => boolean): Promise<void> {
        for (let i = 0; i < 400; i++) { if (what()) return; await Bun.sleep(5) }
        throw new Error(`never happened: ${what.toString()}`)
    }
    return {
        open, commit, heard, hosts, alive, log, asked, until,
        finish: () => turn!.resolve({ ok: true }),
        get conversations() { return running.conversations },
        /** Agents take until `until` to stop. */
        slowly(until: Promise<void>) { stopping = until },
        async restart() { await running.stop(); running = daemon() },
    }
}

const said = (text: string) => ({ content: [text], stimuli: [] })
const texts = (agent: HeldRuntime) => agent.session.log.map(event => event.type)

describe("several interfaces on one agent", () => {
    test("they share one queue, one log and one place in the turn", async () => {
        const { open, heard, until, finish, commit, hosts } = await setup()
        const [terminal, editor] = await Promise.all([open(), open()])
        expect(hosts).toHaveLength(1)
        expect(hosts[0]!.PATH).toBe(process.env.PATH)
        expect(terminal.blueprint.env).toEqual({})
        await terminal.talk.say(said("go"))
        await editor.talk.say(said("and this"))
        await until(() => [terminal, editor].every(one => one.talk.state().queued[0] === "and this" && one.talk.state().busy))
        commit("cognet:tick:complete", {})
        await until(() => heard.includes("+and this"))
        finish()
        await until(() => [terminal, editor].every(one => !one.talk.state().busy))
        expect(texts(terminal)).toEqual(texts(editor))
        expect(await editor.link.run("1 + 1")).toMatchObject({ ok: true, value: "1 + 1" })
    })

    test("either can stop a turn, and what waits is said", async () => {
        const { open, heard, until } = await setup()
        const [terminal, editor] = await Promise.all([open(), open()])
        await terminal.talk.say(said("go"))
        await terminal.talk.say(said("next"))
        await until(() => editor.talk.state().busy)
        expect(editor.talk.interrupt()).toBe(true)
        await until(() => heard.includes("next"))
    })

    test("the first answer is the answer, and the question goes everywhere", async () => {
        const { open, until, asked, conversations } = await setup()
        await Promise.all([open("terminal"), open("editor")])
        const deciding = conversations.decide({ agent: "test", sessionId: "one" }, { id: "call-1", fn: "shell.run", args: [], rule: "no-policy" })
        await until(() => asked.length === 2)
        asked.find(({ who }) => who === "editor")!.answer(true)
        expect(await deciding).toBe(true)
        await until(() => asked.find(({ who }) => who === "terminal")!.signal.aborted)
    })

    test("one that joins late has everything, and hears only what is new", async () => {
        const { open, commit, until } = await setup()
        const first = await open()
        for (let i = 0; i < 2_500; i++) commit("axon:note", { i: i })
        await until(() => first.session.log.length === 2_500)
        const late = await open()
        expect(late.session.log).toHaveLength(2_500)
        const news: string[] = []
        late.bus.onAny(type => { news.push(type) })
        commit("axon:later", {})
        await until(() => news.length > 0)
        expect(news).toEqual(["axon:later"])
    })

    test("cut off, it comes back with nothing lost and nothing twice", async () => {
        const { open, commit, until, restart } = await setup()
        const agent = await open()
        const news: number[] = []
        agent.bus.onAny((type, event) => { if (type === "axon:note") news.push((event as { data: { i: number } }).data.i) })
        commit("axon:note", { i: 0 })
        await until(() => news.length === 1)
        const restarting = restart()
        commit("axon:note", { i: 1 })
        await restarting
        commit("axon:note", { i: 2 })
        await until(() => news.length >= 3)
        expect(news).toEqual([0, 1, 2])
        await agent.talk.say(said("still there?"))
    })

    test("leaving stops what you started, unless someone else has it open", async () => {
        const { open, alive, until } = await setup()
        const terminal = await open()
        const editor = await open()
        await terminal.leave("quit")
        await Bun.sleep(20)
        expect([...alive]).toEqual(["one"])
        await editor.shutdown()
        expect(alive.size).toBe(0)
        await editor.ended

        const alone = await open()
        await alone.leave("quit")
        await until(() => alive.size === 0)

        const detached = await open()
        await detached.leave("detach")
        await Bun.sleep(20)
        expect([...alive]).toEqual(["one"])
    })

    test("one reopened while it is still stopping starts again once it has", async () => {
        const { open, hosts, slowly } = await setup()
        const stopped = Promise.withResolvers<void>()
        slowly(stopped.promise)
        const first = await open()
        await first.leave("quit")
        const again = open()
        await Bun.sleep(20)
        expect(hosts).toHaveLength(1)
        stopped.resolve()
        await (await again).talk.say(said("still here"))
        expect(hosts).toHaveLength(2)
    })

    test("everyone is told when it stops", async () => {
        const { open, conversations } = await setup()
        const [terminal, editor] = await Promise.all([open(), open()])
        await conversations.close("one")
        await Promise.all([terminal.ended, editor.ended])
        await expect(terminal.talk.say(said("hello?"))).rejects.toThrow("no conversation")
    })

    test("a word costs a millisecond or two on its way there and back", async () => {
        const { open, commit, until } = await setup()
        const agent = await open()
        const took: number[] = []
        agent.bus.onAny((_type, event) => { took.push(performance.now() - (event as { data: { at: number } }).data.at) })
        for (let i = 0; i < 400; i++) { commit("axon:note", { at: performance.now() }); if (i % 4 === 0) await Bun.sleep(1) }
        await until(() => took.length === 400)
        took.sort((left, right) => left - right)
        console.log(`event over the socket: median ${took[200]!.toFixed(2)} ms, 99th ${took[396]!.toFixed(2)} ms`)
        expect(took[200]!).toBeLessThan(10)
    })
})
