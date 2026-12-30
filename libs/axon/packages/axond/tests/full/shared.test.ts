import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Platform } from "@arcforge/platform/platform"
import type { HeldRuntime } from "@arcforge/platform/build/runtime"
import { AxonDaemon, Axond, Runner } from "../../src/index"
import { seedMockProvider } from "../setup/supervised"
import { TEST_FRAMEWORK, TEST_USER, TEST_VERSION } from "../setup/user"

/** Two terminals and an editor on one real agent: each its own client of a real daemon, on a socket and a store of their own. */
const stops: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const stop of stops.splice(0).reverse()) await stop() })

async function setup() {
    const root = await mkdtemp(join(tmpdir(), "axs-"))
    stops.push(() => rm(root, { recursive: true, force: true }))
    process.env.AXON_WORKSPACE = TEST_FRAMEWORK.repoRoot
    const store = join(root, "store")
    const seed = Platform({ version: TEST_VERSION, ...TEST_FRAMEWORK, store: store })
    seed.store.profiles.save(TEST_USER.id, { user: { id: TEST_USER.id, email: TEST_USER.email }, auth: { apiKey: TEST_USER.apiKey } })
    seedMockProvider(store)
    const axond = Axond({ root: root, version: TEST_VERSION })
    axond.server.listen()
    stops.push(async () => { axond.conversations.dispose(); await axond.server.close(); await axond.agents.dispose() })
    const project = await seed.projects.create("agent", { name: `shared-${crypto.randomUUID().slice(0, 8)}`, dir: join(root, "agents") })
    await writeFile(join(project.root, "axon.config.ts"), `export default defineAgent({ providers: [Mock()], model: "mock:mock" })\n`)

    const terminal = () => {
        const asked: { id: string; settle(allow: boolean): void; signal: AbortSignal | undefined }[] = []
        const platform = Platform({ version: TEST_VERSION, ...TEST_FRAMEWORK, store: store, cwd: root, runner: Runner({ daemon: AxonDaemon({ root: root }) }) })
        platform.agents.escalations.handle((request, signal) => new Promise(resolve => { asked.push({ id: request.id, signal: signal, settle: allow => resolve({ allow: allow, always: false }) }) }))
        return { platform, asked }
    }
    async function until(what: () => boolean): Promise<void> {
        for (let i = 0; i < 600; i++) { if (what()) return; await Bun.sleep(25) }
        throw new Error(`never happened: ${what.toString()}`)
    }
    return { axond, root, project, terminal, until, editor: AxonDaemon({ root: root }) }
}

const held = (instance: { source: { agent: unknown } }) => instance.source.agent as HeldRuntime
const words = (agent: HeldRuntime, type: string) => agent.session.entries.filter(entry => entry.type === type).map(entry => (entry.data as { content?: string }).content)

describe("one real agent, several interfaces", () => {
    test("is started from a terminal, joined from another and an editor, and outlives the first", async () => {
        const { terminal, project, editor, until, axond } = await setup()
        const [first, second] = [terminal(), terminal()]
        const progress: unknown[] = []
        const started = await first.platform.agents.spawn(project.root, { onProgress: step => { progress.push(step) } })
        expect(progress.length).toBeGreaterThan(0)
        const session = started.sessionId
        const one = held(started)
        const two = held(await second.platform.agents.spawn(project.root, { session: session }))
        expect(two.pid).toBe(one.pid)
        expect(one.engines!.get(one.engines!.primary!).binding.capability.provider).toBe("mock")

        await one.talk.say({ content: ["from a terminal"], stimuli: [] })
        await until(() => !one.talk.state().busy && words(two, "cognet:output:text").length > 0)
        await editor.conversations.say({ agent: project.root, session: session, text: "from the editor" })
        await until(() => [one, two].every(agent => words(agent, "cognet:stimulus:text").includes("from the editor") && !agent.talk.state().busy))
        expect(words(one, "cognet:stimulus:text")).toEqual(["from a terminal", "from the editor"])
        expect(two.session.log.map(event => event.time.seq)).toEqual(one.session.log.map(event => event.time.seq))

        // Asked everywhere, answered once.
        const running = one.link.run(`await process.run("echo hello")`)
        await until(() => first.asked.length === 1 && second.asked.length === 1)
        second.asked[0]!.settle(true)
        expect((await running).ok).toBe(true)
        await until(() => first.asked[0]!.signal!.aborted)

        // An edit reaches everyone, whichever process watches the folder.
        await writeFile(join(project.root, "axon.config.ts"), `export default defineAgent({ providers: [Mock()], model: "mock:mock", description: "edited" })\n`)
        await until(() => [one, two].every(agent => agent.session.log.some(event => event.type.startsWith("axon:reload:"))))

        await first.platform.agents.shutdown()
        await Bun.sleep(100)
        expect(axond.agents.list().map(record => record.sessionId)).toEqual([session])
        expect(second.platform.agents.list().map(instance => instance.sessionId)).toEqual([session])
        await second.platform.agents.stop(session)
        await until(() => axond.agents.list().length === 0)
        expect(second.platform.agents.list()).toEqual([])
    }, 120_000)

    test("a terminal quitting stops what only it had open", async () => {
        const { terminal, project, until, axond } = await setup()
        const { platform } = terminal()
        await platform.agents.spawn(project.root)
        expect(axond.agents.list()).toHaveLength(1)
        await platform.agents.shutdown()
        await until(() => axond.agents.list().length === 0)
    }, 120_000)

    test("a boot that fails says why, to whoever asked for it", async () => {
        const { terminal, project } = await setup()
        await writeFile(join(project.root, "axon.config.ts"), "export default defineAgent({ providers: [Mock()], model: \"mock:mock\", cognet: \"@nobody/nothing\" })\n")
        await expect(terminal().platform.agents.spawn(project.root)).rejects.toThrow()
    }, 120_000)
})
