import { test, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { AxonBlueprint } from "../../../core/src/platform"
import { AxonCloud } from "@arcforge/cloud"
import { KERNEL_ABI_VERSION } from "@arcforge/types"
import { SupervisorSideServices } from "../../src/link"

test("a model that is not there is refused by name, and nothing runs in its place", async () => {
    const root = await mkdtemp(join(tmpdir(), "axon-local-resolution-"))
    const blueprint = AxonBlueprint({
        paths: { root: root, data: ".agent/data" },
        profileProviders: [{ provider: "ollama", url: "http://127.0.0.1:9" }],
        config: { model: "local:gone" },
        cognet: { name: "fixture", version: "1.0.0", abi: KERNEL_ABI_VERSION, path: "/unused-resolution-only", hash: "fixture", mode: { kind: "invocation" },
            uses: { main: { interface: "chat@1", named: "chat@1", methods: {}, primary: true } } },
    })
    const services = await SupervisorSideServices({ blueprint: blueprint,
        cloud: AxonCloud({ reporting: false, environmentCredentials: false }), sessionId: crypto.randomUUID(),
        local: {
            catalogue: async () => [{ id: "here", name: "chat", provider: "local", type: "generate", in: ["text"], out: ["text"], local: true }],
            run: async () => "answer",
            stream: async function* () { yield { type: "done", response: { text: "answer", stopReason: "end", meta: { provider: "local", model: "here", durationMs: 0 } } } },
        },
    })
    try {
        const ask = async () => { for await (const event of services.infer({ role: "main", request: { messages: [{ role: "user", content: "hello" }] } }, new AbortController().signal)) void event }
        await expect(ask()).rejects.toMatchObject({ fault: { code: "MODEL_UNAVAILABLE", provider: "local", model: "gone" } })
        const resolved = services.session.log.find(event => event.type === "axon:inference:complete")
        expect(resolved?.data).toMatchObject({ absent: { provider: "local", model: "gone" } })
        await services.engines.select("local:here")
        await ask()
    } finally {
        await services.close()
        await rm(root, { recursive: true, force: true })
    }
})

test("an unavailable unrelated provider is diagnostic data while local inference succeeds", async () => {
    const root = await mkdtemp(join(tmpdir(), "axon-local-resolution-"))
    const unavailable = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("offline", { status: 503 }) })
    const id = "hf:test/chat@main/model.gguf"
    const blueprint = AxonBlueprint({
        paths: { root: root, data: ".agent/data" },
        profileProviders: [{ provider: "ollama", url: unavailable.url.origin }],
        config: { model: `local:${id}` },
        cognet: { name: "fixture", version: "1.0.0", abi: KERNEL_ABI_VERSION, path: "/unused-resolution-only", hash: "fixture", mode: { kind: "invocation" },
            uses: { main: { interface: "chat@1", named: "chat@1", methods: {}, primary: true } } },
    })
    const services = await SupervisorSideServices({ blueprint: blueprint,
        cloud: AxonCloud({ reporting: false, environmentCredentials: false }), sessionId: crypto.randomUUID(),
        local: {
            catalogue: async () => [{ id: id, name: "chat", provider: "local", type: "generate", in: ["text"], out: ["text"], local: true }],
            run: async () => "local answer",
            stream: async function* () { yield { type: "done", response: { text: "local answer", stopReason: "end", meta: { provider: "local", model: id, durationMs: 0 } } } },
        },
    })
    try {
        const events = []
        for await (const event of services.infer({ role: "main", request: { messages: [{ role: "user", content: "hello" }] } }, new AbortController().signal)) events.push(event)
        expect(events.at(-1)?.type).toBe("done")
        expect(services.engines.get("main").binding.capability.provider).toBe("local")
        expect(services.session.log.some(event => event.type === "axon:inference:provider:failed")).toBe(false)
        const diagnostic = services.session.log.find(event => event.type === "axon:inference:provider:complete" && event.data.provider === "ollama")
        expect(diagnostic?.data).toMatchObject({ provider: "ollama", capabilities: 0, failure: { message: "ollama: /api/tags answered 503" } })
        expect(services.session.log.some(event => event.type === "axon:error")).toBe(false)
    } finally {
        await services.close()
        await unavailable.stop(true)
        await rm(root, { recursive: true, force: true })
    }
})
