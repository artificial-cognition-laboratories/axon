import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AxonBlueprint, CapsulePolicy } from "@arcforge/types"
import { observeErrors, type AxonError } from "@arcforge/err"
import { spawnConfined } from "../../../src/confined"
import { describe, it, expect, afterEach } from "bun:test"

/**
 * An agent that exits before it is up must say WHY.
 *
 * Regression for AX-AGENT-006 on 2.0.246: "the agent process exited with code
 * 0 before connecting", and nothing else. The agent's last words were lost two
 * ways — stderr was read by a fire-and-forget loop the exit arm did not wait
 * for, and stdout went to a terminal a TUI owns — so the report named the
 * symptom and dropped the cause.
 */
describe("spawnConfined — an agent that exits during boot", () => {
    const roots: string[] = []
    afterEach(() => {
        for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
    })

    function boot(source: string) {
        const root = mkdtempSync(join(tmpdir(), "axon-boot-exit-"))
        roots.push(root)
        const entry = join(root, "main.ts")
        writeFileSync(entry, source)
        return spawnConfined({
            sessionId: `boot-exit-${process.pid}-${Date.now()}-${roots.length}`,
            blueprint: { paths: { root: root }, tools: [], env: {} } as unknown as AxonBlueprint,
            policy: { isolation: "none" } as CapsulePolicy,
            services: { async *infer() {}, commit: () => {} } as never,
            entrypoint: entry,
            onError: () => {},
        })
    }

    it("carries what the agent wrote to stderr, even when it exits 0", async () => {
        await expect(boot(`process.stderr.write("cognet bundle is stale\\n"); process.exit(0)`)).rejects.toMatchObject({
            context: { code: 0, stage: "spawned" },
            message: expect.stringContaining("cognet bundle is stale"),
        })
    })

    it("falls back to what it wrote to stdout", async () => {
        await expect(boot(`console.log("no agent.ts in this directory"); process.exit(0)`)).rejects.toMatchObject({
            message: expect.stringContaining("no agent.ts in this directory"),
        })
    })

    it("says plainly when it printed nothing", async () => {
        await expect(boot(`process.exit(0)`)).rejects.toMatchObject({
            message: expect.stringContaining("printed nothing"),
        })
    })

    /**
     * The exit arm runs for every agent, not only one that dies booting —
     * every agent exits eventually. It built its error as it ran, and `err()`
     * reports on construction, so every `axon <agent> -p` filed a fatal
     * AX-AGENT-006 to the crash table as it stopped the agent it had just run.
     */
    it("reports nothing when a booted agent is stopped on purpose", async () => {
        const src = join(import.meta.dir, "..", "..", "..", "src")
        const reported: AxonError[] = []
        const unobserve = observeErrors(error => { reported.push(error) })
        try {
            const agent = await boot(`
                import { connect } from ${JSON.stringify(join(src, "socket"))}
                import { agentHandlers, supervisorProxy } from ${JSON.stringify(join(src, "agent"))}
                import { readLinkEnv } from ${JSON.stringify(join(src, "entry"))}
                let proxy = null
                const idle = async () => undefined
                const channels = await connect({
                    paths: readLinkEnv(),
                    ...agentHandlers({
                        stimulus: async () => ({ admitted: true }), ingest: idle, request: async () => ({ ok: true }),
                        run: idle, prompts: idle, serve: async input => ({ port: input.port }), update: idle,
                        interrupt: () => {}, shutdown: idle, settle: () => proxy.settle(),
                    }),
                    onError: () => {},
                })
                proxy = supervisorProxy(channels)
                proxy.commit("axon:boot:complete", { durationMs: 0 })
                setInterval(() => { if (channels.control.isClosed && channels.data.isClosed) process.exit(0) }, 20)
            `)
            agent.dispose()
            await agent.process.exited
            // The exit arm waits up to 150ms + 500ms for last words before deciding.
            await new Promise(resolve => setTimeout(resolve, 800))
            expect(reported.map(error => error.code)).toEqual([])
        } finally {
            unobserve()
        }
    })
})
