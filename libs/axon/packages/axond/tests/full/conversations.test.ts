import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { workplace } from "@arcforge/platform/build/runtime"
import { Platform } from "@arcforge/platform/platform"
import { Axond } from "../../src/axond"
import { Carrying, Conversations, UnfinishedWork } from "../../src/conversations/index"
import type { Launched } from "../../src/launcher/index"
import { seedMockProvider } from "../setup/supervised"
import { TEST_FRAMEWORK, TEST_USER, TEST_VERSION } from "../setup/user"

/** A real agent, in its own process, held for a person: started under a chosen id, spoken to, stopped, and taken up again. */
const dirs: string[] = []
const stops: (() => Promise<void>)[] = []
afterEach(async () => {
    for (const stop of stops.splice(0)) await stop()
    await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})
async function scratch(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "axc-"))
    dirs.push(dir)
    return dir
}

/** The default mind, as it is here, around a scripted model that holds its own conversation. */
const CONVERSING = `import mind from ${JSON.stringify(join(import.meta.dir, "../../../../../../registry/cognets/default-mk2/cognet.config"))}
export default defineAgent({ cognet: mind, providers: [{ provider: "mock-converse" }], policy: { shell: { allow: ["*"] } } })
`

async function setup(config = `export default defineAgent({ providers: [Mock()], model: "mock:mock" })\n`) {
    const store = await scratch()
    const seed = Platform({ version: TEST_VERSION, ...TEST_FRAMEWORK, store: store })
    seed.store.profiles.save(TEST_USER.id, { user: { id: TEST_USER.id, email: TEST_USER.email }, auth: { apiKey: TEST_USER.apiKey } })
    seedMockProvider(store)

    const unfinished = UnfinishedWork({ root: join(await scratch(), "unfinished") })
    let conversations: ReturnType<typeof Conversations>
    // eslint-disable-next-line prefer-const -- read through the thunks, after both exist.
    let platform: ReturnType<typeof Platform>
    const axond = Axond({ root: await scratch(), cloud: () => platform.cloud.client, decide: (context, call) => conversations.decide(context, call) })
    const start = () => Platform({ version: TEST_VERSION, ...TEST_FRAMEWORK, store: store, daemon: axond.agents })
    platform = start()
    let last: { run(code: string): Promise<unknown> } | null = null
    const manager = () => Conversations({
        machine: { running: session => axond.agents.list().some(record => record.sessionId === session), watch: listener => axond.agents.watch(() => listener()) },
        places: { of: () => null, keep: () => {}, forget: () => {} },
        unfinished: unfinished,
        doors: { ready: async asked => ({ asked: asked, world: asked }), again: async place => place },
        // The daemon's own launcher, on a store that is not the user's.
        launcher: {
            undisturbed: async (ref, work, options) => { await (await platform.agents.resolve(ref)).watcher.during(work, options) },
            relocatable: async (ref, { session, to }) => { workplace.of({ root: ref, session: session, relocate: to }) },
            escalations: async () => platform.agents.escalations,
            prefer: async (ref, model) => { await (await platform.agents.resolve(ref)).model.set(model) },
            async launch(ref, input = {}): Promise<Launched> {
                const instance = await platform.agents.spawn(await platform.agents.resolve(ref), {
                    ...(input.session ? { session: input.session } : {}),
                    ...(input.workspace !== undefined ? { workspace: input.workspace } : {}), ...(input.relocate !== undefined ? { relocate: input.relocate } : {}),
                })
                if (instance.source.kind !== "linked") throw new Error("expected a linked agent")
                const agent = instance.source.agent
                last = agent.link as unknown as typeof last
                return { session: instance.sessionId, name: "test", root: ref, workspace: instance.workspace!, pid: agent.pid, tier: agent.tier, blueprint: agent.blueprint, background: () => agent.background(), reload: () => agent.reload(), link: agent.link, bus: agent.bus, engines: agent.engines ?? null, record: agent.session, stop: () => platform.agents.stop(instance.sessionId) }
            },
        },
    })
    conversations = manager()
    /** The daemon goes without a word, and its agents with it; the next one takes over what it left. */
    async function outage() {
        conversations.dispose()
        for (const record of axond.agents.list()) process.kill(record.pid, "SIGKILL")
        while (axond.agents.list().length > 0) await Bun.sleep(20)
        platform = start()
        conversations = manager()
        const carrying = Carrying({ conversations: conversations, store: unfinished, allowed: () => true, settleMs: 50 })
        stops.push(async () => carrying.dispose())
        return { conversations: conversations, carrying: carrying }
    }
    const project = await platform.projects.create("agent", { name: `chat-${crypto.randomUUID().slice(0, 8)}`, dir: await scratch() })
    await writeFile(join(project.root, "axon.config.ts"), config)
    const session = crypto.randomUUID()
    const file = join(project.root, ".agent/data/sessions", `${session}.jsonl`)
    stops.push(async () => { conversations.dispose(); await axond.agents.dispose() })
    const log = () => existsSync(file) ? readFileSync(file, "utf8").split("\n").slice(0, -1).map(line => JSON.parse(line) as { type: string; data: Record<string, unknown> }) : []
    async function until(type: string, count = 1): Promise<Record<string, unknown>> {
        for (let i = 0; i < 300; i++) {
            const found = log().filter(line => line.type === type)
            if (found.length >= count) return found[count - 1]!.data
            await Bun.sleep(50)
        }
        throw new Error(`never saw ${count} of ${type}; the log has ${[...new Set(log().map(line => line.type))].join(", ")}`)
    }
    return { conversations, outage, unfinished, axond, agent: project.root, session, log, until, run: (code: string) => last!.run(code), grants: () => platform.store.profiles.active()!.grants }
}

describe("a conversation held by the daemon", () => {
    test("is put to work in another folder until it's spoken to, and keeps that one from wherever it's taken up", async () => {
        const { conversations, agent, session, log, until } = await setup()
        const [first, second, elsewhere] = [await scratch(), await scratch(), await scratch()]
        const works = (): unknown => log().findLast(line => line.type === "axon:boot:start")?.data.workspace
        await conversations.open({ agent: agent, session: session, workspace: first })
        await until("axon:boot:start")
        expect(works()).toBe(first)
        await conversations.relocate({ agent: agent, session: session, to: second })
        await until("axon:boot:start", 2)
        expect(works()).toBe(second)
        await conversations.say({ agent: agent, session: session, text: "hello" })
        await until("kernel:run:complete")
        await expect(conversations.relocate({ agent: agent, session: session, to: first })).rejects.toThrow("spoken to")
        await conversations.close(session)
        await conversations.open({ agent: agent, session: session, workspace: elsewhere })
        await until("axon:boot:start", 3)
        expect(works()).toBe(second)
    }, 60_000)

    test("starts under the id it is given, answers, stops, and carries on in the same log", async () => {
        const { conversations, agent, session, log, until, axond } = await setup()
        const opening = conversations.open({ agent, session })
        // Its boot is on record before it is up, which is what a page shows meanwhile.
        await until("build:start")
        await opening
        await conversations.say({ agent, session, text: "hello" })
        await until("cognet:settled")
        expect(log().some(line => line.type.startsWith("cognet:output:"))).toBe(true)

        await conversations.close(session)
        expect(axond.agents.list().some(record => record.sessionId === session)).toBe(false)
        await conversations.say({ agent, session, text: "and again" })
        await until("cognet:settled", 2)
        expect(log().filter(line => line.type === "cognet:stimulus:text").map(line => line.data.content)).toEqual(["hello", "and again"])
    }, 120_000)

    test("one killed from outside comes back when spoken to", async () => {
        const { conversations, agent, session, until, axond } = await setup()
        await conversations.open({ agent, session })
        const pid = axond.agents.list().find(record => record.sessionId === session)!.pid
        process.kill(pid, "SIGKILL")
        while (axond.agents.list().some(record => record.sessionId === session)) await Bun.sleep(20)
        await conversations.say({ agent, session, text: "back?" })
        await until("cognet:settled")
    }, 120_000)

    test("a signal to the agent alone ends it in order, which is how an editor stops one it does not hold", async () => {
        const { conversations, agent, session, log, axond } = await setup()
        await conversations.open({ agent, session })
        const { pid } = axond.agents.list().find(record => record.sessionId === session)!
        process.kill(pid, "SIGTERM")
        const until = Date.now() + 5_000
        while (axond.agents.list().some(record => record.sessionId === session) && Date.now() < until) await Bun.sleep(20)
        expect(axond.agents.list().some(record => record.sessionId === session)).toBe(false)
        expect(log().some(line => line.type.startsWith("axon:shutdown"))).toBe(true)
    }, 120_000)

    test("what it asks is answered by the id its log gives, and always is remembered", async () => {
        const { conversations, agent, session, until, run } = await setup()
        await conversations.open({ agent, session })
        const running = run(`await process.run("echo hello")`)
        const { id } = await until("process:policy:escalation")
        expect(await conversations.answer({ session, id: String(id), allow: true, always: true })).toBe(true)
        await running
        expect(await until("process:policy:decision")).toMatchObject({ id: id, allow: true })
        // Asked the same again, nobody is.
        await run(`await process.run("echo hello")`)
        expect(await until("process:policy:decision", 2)).toMatchObject({ allow: true })
        expect(await conversations.answer({ session, id: String(id), allow: true, always: false })).toBe(false)
    }, 120_000)

    test("a command put in the background leaves the agent at rest, and it says so when that is done", async () => {
        const { conversations, agent, session, log, until } = await setup(CONVERSING)
        await conversations.open({ agent, session })
        const outputs = () => log().filter(line => line.type === "cognet:output:text").map(line => line.data.content).join("")
        const working = () => (log().findLast(line => line.type === "cognet:activity")?.data.working ?? []) as string[]
        expect(await conversations.background(session)).toBe(false)
        await conversations.say({ agent, session, text: "sleep 3000" })
        await until("cognet:output:step")
        expect(await conversations.background(session)).toBe(true)
        await until("cognet:settled")
        for (let i = 0; i < 50 && working().length > 0; i++) await Bun.sleep(20)
        expect(working()).toEqual([])
        expect(outputs()).toContain("it goes on")
        expect(outputs()).not.toContain("the command finished")

        // Spoken to meanwhile, it answers as ever.
        await conversations.say({ agent, session, text: "hello" })
        await until("cognet:settled", 2)
        expect(outputs()).toContain("you said hello")

        await until("axon:background", 2)
        for (let i = 0; i < 100 && !outputs().includes("the command finished"); i++) await Bun.sleep(20)
        expect(outputs()).toContain("you said the command finished")
        expect(log().filter(line => line.type === "axon:error")).toEqual([])
    }, 120_000)

    test("one the daemon stopped under goes on with the next daemon, and one that was done does not", async () => {
        const { conversations, outage, unfinished, agent, session, log, until } = await setup(CONVERSING)
        const outputs = () => log().filter(line => line.type === "cognet:output:text").map(line => line.data.content).join("")
        await conversations.say({ agent, session, text: "hello" })
        await until("cognet:settled")
        for (let i = 0; i < 100 && unfinished.of(session); i++) await Bun.sleep(20)
        expect(unfinished.list()).toEqual([])
        await conversations.say({ agent, session, text: "sleep 60000" })
        await until("cognet:output:step")
        expect(unfinished.of(session)).toMatchObject({ why: "cut", ask: false, unread: [] })

        const next = await outage()
        expect(await next.carrying.of(session)).toMatchObject({ why: "cut" })
        next.carrying.start()
        for (let i = 0; i < 200 && !outputs().includes("you said The Axon daemon stopped"); i++) await Bun.sleep(50)
        expect(outputs()).toContain("you said The Axon daemon stopped")
        expect(log().findLast(line => line.type === "cognet:stimulus:text")!.data.channel).toBe("daemon")
        for (let i = 0; i < 100 && unfinished.of(session); i++) await Bun.sleep(20)
        expect(unfinished.list()).toEqual([])
        expect(await next.carrying.of(session)).toBeNull()
    }, 120_000)

    test("stopping one in the middle of a turn is not recorded as a failure", async () => {
        const { conversations, agent, session, log, until } = await setup(CONVERSING)
        await conversations.open({ agent, session })
        await conversations.say({ agent, session, text: "sleep 60000" })
        await until("cognet:output:step")
        await conversations.close(session)
        expect(log().filter(line => line.type === "axon:error")).toEqual([])
    }, 120_000)

    test("nor is stopping one that is listening for something in the background", async () => {
        const { conversations, agent, session, log, until } = await setup(CONVERSING)
        await conversations.open({ agent, session })
        await conversations.say({ agent, session, text: "sleep 60000" })
        await until("cognet:output:step")
        await conversations.background(session)
        await until("cognet:settled")
        await Bun.sleep(200)
        await conversations.close(session)
        await Bun.sleep(200)
        expect(log().filter(line => line.type === "axon:error")).toEqual([])
    }, 120_000)

    test("is shown a screen it doesn't look at: the pictures are kept with the session, and nothing wakes, is said or is logged", async () => {
        const { conversations, agent, session, log } = await setup(CONVERSING)
        await conversations.open({ agent: agent, session: session })
        expect(conversations.takes({ session: session, channel: "/screen" })).toBe(false)
        // Its first wake is its own, to make ready.
        await Bun.sleep(1_000)
        const before = log().map(line => line.type).filter(type => type !== "axon:usage")
        for (let i = 0; i < 20; i++) expect(await conversations.sense({ session: session, channel: "/screen", mime: "image/jpeg", data: Buffer.from(`picture ${i}`).toString("base64"), sensed: i })).toBe(true)
        await Bun.sleep(1_000)
        expect(log().map(line => line.type).filter(type => type !== "axon:usage")).toEqual(before)
        const data = join(agent, ".agent/data")
        const seen = readFileSync(join(data, "sensory", session, "000000.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as { type: string; data: { channel: string; ref: { uri: string } } })
        expect(seen.map(({ type, data }) => `${type} ${data.channel}`)).toEqual(Array(20).fill("cognet:stimulus:visual /screen"))
        expect(readFileSync(new URL(seen.at(-1)!.data.ref.uri), "utf8")).toBe("picture 19")
        // And what is said to it still arrives.
        await conversations.say({ agent: agent, session: session, text: "hello" })
        for (let i = 0; i < 200 && !log().some(line => line.type === "cognet:output:text"); i++) await Bun.sleep(50)
        expect(log().some(line => line.type === "cognet:output:text")).toBe(true)
    }, 60_000)

    test("started again in the same session, is shown the newest of a screen where a reader looks for it", async () => {
        const { conversations, agent, session } = await setup(CONVERSING)
        const show = async (from: number, to: number) => {
            for (let i = from; i < to; i++) expect(await conversations.sense({ session: session, channel: "/screen", mime: "image/jpeg", data: Buffer.from(`picture ${i}`).toString("base64"), sensed: i })).toBe(true)
        }
        await conversations.open({ agent: agent, session: session })
        await show(0, 3)
        await conversations.close(session)
        await conversations.open({ agent: agent, session: session })
        await show(3, 6)
        await Bun.sleep(500)
        const dir = join(agent, ".agent/data", "sensory", session)
        const parts = readdirSync(dir).filter(name => name.endsWith(".jsonl")).sort()
        // The live end is the last part by name: what Fleet's preview reads.
        const newest = readFileSync(join(dir, parts.at(-1)!), "utf8").trim().split("\n").map(line => JSON.parse(line) as { data: { ref: { uri: string } } })
        expect(readFileSync(new URL(newest.at(-1)!.data.ref.uri), "utf8")).toBe("picture 5")
        expect(parts.length).toBe(2)
    }, 60_000)
})
