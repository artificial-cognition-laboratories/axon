import { describe, expect, test } from "bun:test"
import { Hub, Verdict } from "../../src/models/hub"
import type { MachineT } from "../../src/machine"
import type { InventoryT } from "../../src/models/inventory"
import type { ResidenceT } from "../../src/models/residence"
import type { InstallableRuntime } from "../../src/models/types"

/** A Hugging Face listing of one repository, holding these files. */
function listing(id: string, task: string | undefined, files: string[], extra: Record<string, unknown> = {}) {
    return { id: id, ...(task ? { pipeline_tag: task } : {}), tags: [], siblings: files.map(name => ({ rfilename: name })), ...extra }
}

function hub(models: unknown[], installed: InstallableRuntime[] = ["llama.cpp", "transformers", "onnx", "kokoro"], ollama: string[] | null = [], repository?: (href: string) => Promise<Response>) {
    const fetcher = (async (url: string | URL) => {
        const href = String(url)
        if (href === "https://ollama.com/api/tags") return ollama ? Response.json({ models: ollama.map(name => ({ name: name })) }) : new Response("", { status: 503 })
        if (href.startsWith("https://huggingface.co/api/models?")) return new Response(JSON.stringify(models), { headers: { link: "" } })
        if (repository) return repository(href)
        throw new Error(`unexpected fetch: ${href}`)
    }) as typeof fetch
    return Hub({
        machine: { budget: { current: () => null }, hardware: { current: () => ({ vram: 8e9 }) } } as unknown as MachineT,
        inventory: { current: [] } as unknown as InventoryT,
        residence: { has: () => false } as unknown as ResidenceT,
        verdict: Verdict({ installed: () => new Set(installed) }),
        results: { all: () => ({}) },
        fetch: fetcher,
    })
}

async function verdicts(models: unknown[], installed?: InstallableRuntime[]) {
    const page = await hub(models, installed).search({ source: "huggingface", text: "", sort: "trending" })
    return Object.fromEntries(page.models.map(model => [model.repo, model.verdict]))
}

describe("hub: whether a model runs here", () => {
    test("nothing a registry lists is hidden, and each one says whether it runs", async () => {
        const found = await verdicts([
            listing("a/chat-gguf", "text-generation", ["model-Q4_K_M.gguf", "model-Q8_0.gguf"]),
            listing("a/untagged-gguf", undefined, ["model-Q4_K_M.gguf"]),
            listing("a/asr-onnx", "automatic-speech-recognition", ["config.json", "onnx/encoder_model.onnx", "onnx/decoder_model_merged.onnx", "tokenizer.json", "preprocessor_config.json"]),
            listing("a/asr-safetensors", "automatic-speech-recognition", ["config.json", "model.safetensors"]),
            listing("a/sees-gguf", "image-text-to-text", ["model-Q4_K_M.gguf", "mmproj-F16.gguf"]),
            listing("a/helpers", "image-text-to-text", ["model-mmproj-F16.gguf", "MTP/mtp-Q8_0.gguf", "MTP/dflash-Q8_0.gguf", "model-LoRA.gguf"]),
            listing("a/untagged-image", undefined, ["flux-Q4_K_M.gguf"], { gguf: { architecture: "flux" } }),
            listing("a/tts-gguf", "text-to-speech", ["backbone-q8_0.gguf"]),
            listing("a/sharded", "text-generation", ["model-00001-of-00002.gguf", "model-00002-of-00002.gguf"]),
            listing("a/empty", "image-to-3d", ["README.md"]),
        ])
        expect(Object.keys(found)).toHaveLength(10)
        expect(found["a/chat-gguf"]).toMatchObject({ state: "runs", runtime: "llama.cpp" })
        expect(found["a/untagged-gguf"]).toMatchObject({ state: "runs", runtime: "llama.cpp" })
        expect(found["a/sees-gguf"]).toMatchObject({ state: "runs", runtime: "llama.cpp", why: expect.stringContaining("language half") })
        expect(found["a/helpers"]?.state).toBe("no")
        expect(found["a/untagged-image"]).toMatchObject({ state: "no", why: expect.stringContaining("language models only") })
        expect(found["a/asr-safetensors"]).toMatchObject({ state: "no", why: expect.stringContaining("safetensors") })
        expect(found["a/tts-gguf"]).toMatchObject({ state: "no", why: expect.stringContaining("language models only") })
        expect(found["a/sharded"]).toMatchObject({ state: "no", why: expect.stringContaining("split") })
        expect(found["a/empty"]).toMatchObject({ state: "no", why: "no weight files in the repository" })
    })

    test("a runtime not installed yet is named, not refused", async () => {
        const found = await verdicts([listing("a/chat-gguf", "text-generation", ["model-Q4_K_M.gguf"])], [])
        expect(found["a/chat-gguf"]).toMatchObject({ state: "runtime", runtime: "llama.cpp" })
    })
})

test("hub: a gated model is shown without its card, and any other that hides one is a failure", async () => {
    const asked = (gated: boolean) => hub([], [], [], async href => href.includes("/raw/") ? new Response("", { status: 401 }) : Response.json(listing("a/b", "text-to-image", ["b.safetensors"], { gated: gated ? "auto" : false }))).model("a/b")
    expect(await asked(true)).toMatchObject({ repo: "a/b", gated: true, readme: null, sealed: true })
    await expect(asked(false)).rejects.toThrow("would not show the card")
})

describe("hub: every source in one list", () => {
    const some = (count: number) => Array.from({ length: count }, (_, index) => listing(`a/model-${index}`, "text-generation", ["model-Q4_K_M.gguf"]))
    const query = { text: "", sort: "trending" as const }

    test("Ollama's are spread among Hugging Face's, whose order is kept, and all of them are reached", async () => {
        const page = await hub(some(8), [], ["one", "two", "three"]).search(query)
        expect(page.models.map(model => model.name)).toEqual(["model-0", "model-1", "model-2", "model-3", "one", "model-4", "model-5", "model-6", "model-7", "two", "three"])
        expect(page.missing).toEqual([])
    })

    test("a filter Ollama has no answer to leaves it out", async () => {
        const page = await hub(some(4), [], ["one"]).search({ ...query, library: "gguf" })
        expect(page.models.map(model => model.source)).not.toContain("ollama")
    })

    test("Ollama being down is said, and the rest still stands", async () => {
        const page = await hub(some(2), [], null).search(query)
        expect(page.models).toHaveLength(2)
        expect(page.missing).toEqual([{ source: "ollama", why: expect.stringContaining("503") }])
    })
})
