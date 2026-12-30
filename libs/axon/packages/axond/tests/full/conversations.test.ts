import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Platform } from "@arcforge/platform/platform"
import { Axond } from "../../src/axond"
import { Conversations } from "../../src/conversations/index"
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

async function setup() {
    const store = await scratch()
    const seed = Platform({ version: TEST_VERSION, ...TEST_FRAMEWORK, store: store })
    seed.store.profiles.save(TEST_USER.id, { user: { id: TEST_USER.id, email: TEST_USER.email }, auth: { apiKey: TEST_USER.apiKey } })
    seedMockProvider(store)

    let conversations: ReturnType<typeof Conversations>
    // eslint-disable-next-line prefer-const -- read through the thunks, after both exist.
    let platform: ReturnType<typeof Platform>
    const axond = Axond({ root: await scratch(), cloud: () => platform.cloud.client, decide: (context, call) => conversations.decide(context, call) })
    platform = Platform({ version: TEST_VERSION, ...TEST_FRAMEWORK, store: store, daemon: axond.agents })
    let last: { run(code: string): Promise<unknown> } | null = null
    conversations = Conversations({
        machine: { running: session => axond.agents.list().some(record => record.sessionId === session), watch: listener => axond.agents.watch(() => listener()) },
        places: { of: () => null, keep: () => {}, forget: () => {} },
        doors: { ready: async asked => ({ asked: asked, world: asked }), again: async place => place },
        // The daemon's own launcher, on a store that is not the user's.
        launcher: {
            undisturbed: async (ref, work, options) => { await (await platform.agents.resolve(ref)).watcher.during(work, options) },
            escalations: async () => platform.agents.escalations,
            prefer: async (ref, model) => { await (await platform.agents.resolve(ref)).model.set(model) },
            async launch(ref, input = {}): Promise<Launched> {
                const instance = await platform.agents.spawn(await platform.agents.resolve(ref), input.session ? { session: input.session } : {})
                if (instance.source.kind !== "linked") throw new Error("expected a linked agent")
                const agent = instance.source.agent
                last = agent.link as unknown as typeof last
                return { session: instance.sessionId, name: "test", root: ref, workspace: ref, pid: agent.pid, tier: agent.tier, blueprint: agent.blueprint, reload: () => agent.reload(), link: agent.link, bus: agent.bus, engines: agent.engines ?? null, record: agent.session, stop: () => platform.agents.stop(instance.sessionId) }
            },
        },
    })
    const project = await platform.projects.create("agent", { name: `chat-${crypto.randomUUID().slice(0, 8)}`, dir: await scratch() })
    await writeFile(join(project.root, "axon.config.ts"), `export default defineAgent({ providers: [Mock()], model: "mock:mock" })\n`)
    const session = crypto.randomUUID()
    const file = join(project.root, ".agent/data/sessions", `${session}.jsonl`)
    stops.push(async () => { conversations.dispose(); await axond.agents.dispose() })
    const log = () => existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as { type: string; data: Record<string, unknown> }) : []
    async function until(type: string, count = 1): Promise<Record<string, unknown>> {
        for (let i = 0; i < 300; i++) {
            const found = log().filter(line => line.type === type)
            if (found.length >= count) return found[count - 1]!.data
            await Bun.sleep(50)
        }
        throw new Error(`never saw ${count} of ${type}; the log has ${[...new Set(log().map(line => line.type))].join(", ")}`)
    }
    return { conversations, axond, agent: project.root, session, log, until, run: (code: string) => last!.run(code), grants: () => platform.store.profiles.active()!.grants }
}

describe("a conversation held by the daemon", () => {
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
})
