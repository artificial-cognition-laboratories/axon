import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { connect, serve, type LinkChannels, type SocketPaths } from "../../src/socket"
import { SupervisorLink, supervisorHandlers, type SupervisorServices } from "../../src/supervisor"
import { agentHandlers, supervisorProxy, type AgentServices } from "../../src/agent"

/**
 * A completion reply never overtakes the commits made before it.
 *
 * Commits ride the DATA channel, batched until the next turn of the agent's
 * event loop; a `request` reply rides CONTROL and went out the moment the wake
 * settled. So the reply could arrive first, and `axon <agent> -p` — which
 * prints the answer off the commit stream and stops the agent when `request`
 * resolves — stopped it with the answer still queued: no output, a session
 * log that ended at `kernel:engine:firstToken`, and, in the packaged CLI, a
 * process that never exited. Seen on every release smoke test since 2.0.251.
 */
describe("link — settle before a completion reply", () => {
    let dir: string
    let paths: SocketPaths
    const opened: LinkChannels[] = []

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), "axon-settle-"))
        paths = { control: join(dir, "c.sock"), data: join(dir, "d.sock") }
    })

    afterEach(() => {
        for (const channels of opened.splice(0)) channels.close()
        rmSync(dir, { recursive: true, force: true })
    })

    async function wire(verbs: (proxy: () => ReturnType<typeof supervisorProxy>) => Partial<AgentServices>) {
        // Applied LATER, the way the daemon's is: a commit is written to disk
        // and only then announced on the bus. Settling has to cover that
        // second half too — the reader `-p` prints from is the bus.
        const committed: string[] = []
        const inFlight = new Set<Promise<void>>()
        const services: SupervisorServices = {
            async *infer() {},
            transform: async () => { throw new Error("transform is not wired in this test") },
            converse: async () => { throw new Error("converse is not wired in this test") },
            commit: type => {
                const applied = new Promise<void>(resolve => setTimeout(resolve, 10)).then(() => {
                    committed.push(type as string)
                    inFlight.delete(applied)
                })
                inFlight.add(applied)
            },
            settle: async () => { await Promise.all([...inFlight]) },
        }
        let proxy: ReturnType<typeof supervisorProxy> | null = null
        const fromAgent = () => {
            if (!proxy) throw new Error("the agent used its supervisor before connecting")
            return proxy
        }
        const agentSide: AgentServices = {
            stimulus: async () => ({ admitted: true }),
            ingest: async () => {},
            sense: async () => {},
            request: async () => ({ ok: true }),
            run: async () => undefined,
            prompts: async () => undefined,
            serve: async input => ({ port: input.port }),
            update: async () => {},
            interrupt: () => {},
            shutdown: async () => {},
            settle: () => fromAgent().settle(),
            ...verbs(fromAgent),
        }

        const serving = serve({ paths: paths, ...supervisorHandlers(services), onError: () => {} })
        const agentChannels = await connect({ paths: paths, ...agentHandlers(agentSide), onError: () => {} })
        const supervisorChannels = await serving
        opened.push(agentChannels, supervisorChannels)
        proxy = supervisorProxy(agentChannels)

        const supervisor = SupervisorLink({ channels: supervisorChannels, services: services, onError: () => {} })
        return { supervisor: supervisor, committed: committed }
    }

    it("delivers a request's output before the request resolves", async () => {
        const { supervisor, committed } = await wire(agent => ({
            request: async () => {
                agent().commit("cognet:output:text" as never, { content: "answer" } as never)
                return { ok: true }
            },
        }))

        await supervisor.request({ content: "hello" })
        expect(committed).toEqual(["cognet:output:text"])
    })

    it("delivers a run's output before the run resolves", async () => {
        const { supervisor, committed } = await wire(agent => ({
            run: async () => {
                agent().commit("process:proc:complete" as never, {} as never)
                return { ok: true }
            },
        }))

        await supervisor.run("1 + 1")
        expect(committed).toEqual(["process:proc:complete"])
    })

    it("delivers the commits of a request that fails before the failure", async () => {
        const { supervisor, committed } = await wire(agent => ({
            request: async () => {
                agent().commit("axon:error" as never, {} as never)
                throw new Error("the wake failed")
            },
        }))

        await expect(supervisor.request({ content: "hello" })).rejects.toThrow("the wake failed")
        expect(committed).toEqual(["axon:error"])
    })
})
