import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Machine } from "../../src/machine"
import { Adapters, Models, Runtimes, type LoadedWeight, type ModelAdapter, type TrialEvent, type TrialRequest } from "../../src/models"
import { Artifacts } from "../../src/models/catalog"
import { asked, Code, PYTHON } from "../../src/models/python"
import { Host } from "../../src/models/python/host"

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function scratch(files: Record<string, string> = {}): string {
    const root = mkdtempSync(join(tmpdir(), "axond-trial-"))
    roots.push(root)
    for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text) }
    return root
}
const request = (model: string, more: Partial<TrialRequest> = {}): TrialRequest => ({ model: model, task: "text-generation", before: [], settings: {}, ...more, input: { words: "Hi", media: [], labels: [], points: [], question: null, raw: null, ...more.input } })
async function all(events: AsyncGenerator<TrialEvent>): Promise<TrialEvent[]> { return Array.fromAsync(events) }

/** A store holding these models, each one file, run by an adapter that says what it was given. */
function store(names: string[], opts: { runtime?: ModelAdapter["runtime"]; fits?: true; budget?: number } = {}) {
    const root = scratch()
    const index: Record<string, unknown> = {}
    names.forEach((name, at) => {
        const hash = String(at).repeat(64)
        mkdirSync(join(root, hash))
        writeFileSync(join(root, hash, `${name}.gguf`), "GGUF")
        index[`hf:lab/${name}@main/${name}.gguf`] = { sha256: hash, file: `${name}.gguf`, traits: { capability: "chat", type: "generate", in: ["text"], out: ["text"], task: "text-generation" } }
    })
    writeFileSync(join(root, "index.json"), JSON.stringify(index))
    const log: string[] = []
    const adapter: ModelAdapter = {
        runtime: opts.runtime ?? "llama.cpp", claims: () => true, ...(opts.fits ? { fits: true as const } : {}),
        load: async (path, as): Promise<LoadedWeight> => {
            log.push(`load ${path.split("/").at(-1)} ${as?.task}`)
            return {
                bytes: 4, device: "gpu", engine: "generate", run: async () => "", generate: async () => "",
                async *answer(given) { yield { type: "more", text: given.input.words }; yield { type: "answer", answer: { kind: "text", text: given.input.words } } },
                unload: async () => { log.push(`unload ${path.split("/").at(-1)}`) },
            }
        },
    }
    const runtimes = Runtimes({ root: join(root, "runtimes"), run: async (_command, cwd) => { await Bun.write(join(cwd, "node_modules", "node-llama-cpp", "index.js"), ""); return { ok: true, output: "" } } })
    const models = Models({ root: root, runtimes: runtimes, adapters: Adapters([adapter]), machine: Machine({ residencyRoot: join(root, "holds"), budget: () => opts.budget ?? Number.MAX_SAFE_INTEGER }) })
    return { models: models, runtimes: runtimes, log: log }
}

describe("a model being tried", () => {
    test("says what it needs first, and answers once it has it", async () => {
        const { models, runtimes } = store(["a"])
        expect(await all(models.trial.ask(request("hf:lab/a")))).toEqual([{ type: "needs", need: { kind: "runtime", runtime: "llama.cpp" } }])
        await runtimes.install("llama.cpp")
        const events = await all(models.trial.ask(request("hf:lab/a")))
        expect(events.map(({ type }) => type)).toEqual(["stage", "more", "done"])
        expect(events.at(-1)).toMatchObject({ answer: { kind: "text", text: "Hi" }, ran: { runtime: "llama.cpp", device: "gpu" } })
    })

    test("the next one tried takes its place, and what anyone else loaded is left alone", async () => {
        const { models, runtimes, log } = store(["a", "b", "mine"])
        await runtimes.install("llama.cpp")
        await models.pin("hf:lab/mine@main/mine.gguf")
        for (const name of ["a", "a", "b", "mine"]) await all(models.trial.ask(request(`hf:lab/${name}`)))
        expect(log).toEqual(["load mine.gguf text-generation", "load a.gguf text-generation", "unload a.gguf", "load b.gguf text-generation"])
    })

    test("one that fits itself in is not refused for its size, and any other is", async () => {
        const full = { budget: 1 }
        const [fixed, fits] = [store(["a"], full), store(["a"], { ...full, fits: true })]
        for (const { runtimes } of [fixed, fits]) await runtimes.install("llama.cpp")
        await expect(all(fixed.models.trial.ask(request("hf:lab/a")))).rejects.toThrow("of graphics memory")
        expect((await all(fits.models.trial.ask(request("hf:lab/a")))).at(-1)?.type).toBe("done")
    })
})

describe("how a model last did here", () => {
    test("is kept with the model, whether it answered or why it did not, and never what was said", async () => {
        const { models, runtimes } = store(["a"])
        await runtimes.install("llama.cpp")
        const tried = async () => (await models.hub.held())[0]!.local.tried
        expect(await tried()).toBeNull()
        await all(models.trial.ask(request("hf:lab/a", { input: { words: "a secret", media: [], labels: [], points: [], question: null, raw: null } })))
        expect(await tried()).toMatchObject({ problem: null, bytes: 4, ran: { runtime: "llama.cpp", device: "gpu" } })
        expect(JSON.stringify(await tried())).not.toContain("secret")

        const small = store(["a"], { budget: 1 })
        await small.runtimes.install("llama.cpp")
        await expect(all(small.models.trial.ask(request("hf:lab/a")))).rejects.toThrow()
        expect((await small.models.hub.held())[0]!.local.tried).toMatchObject({ problem: expect.stringContaining("of graphics memory"), timing: null })
    })
    test("is not changed by being stopped", async () => {
        const { models, runtimes } = store(["a"])
        await runtimes.install("llama.cpp")
        const gone = new AbortController()
        await expect((async () => { for await (const event of models.trial.ask(request("hf:lab/a"), gone.signal)) if (event.type === "stage") gone.abort(new Error("stopped")) })()).rejects.toThrow()
        expect((await models.hub.held())[0]!.local.tried).toBeNull()
    })
})

describe("code a model brings", () => {
    test("is asked about once, and again when it changes", () => {
        const model = scratch({ "config.json": '{"auto_map": {"AutoModel": "own.Own"}}', "own.py": "one" })
        const code = Code({ path: join(scratch(), "allowed.json") })
        expect(code.of(model)).toEqual({ files: ["own.py"], allowed: false })
        code.allow(model)
        expect(code.of(model)?.allowed).toBe(true)
        writeFileSync(join(model, "own.py"), "two")
        expect(code.of(model)?.allowed).toBe(false)
    })

    test("counts in a pipeline wherever it is, and not where nothing calls for it", () => {
        const code = Code({ path: join(scratch(), "allowed.json") })
        expect(code.of(scratch({ "model_index.json": "{}", "transformer/own.py": "" }))?.files).toEqual(["transformer/own.py"])
        expect(code.of(scratch({ "config.json": "{}", "train.py": "" }))).toBeNull()
    })
})

describe("the files a Python model is downloaded as", () => {
    const { pytorch } = Artifacts()
    test("one copy of the weights, and none of what is for something else", () => {
        expect(pytorch(["README.md", "config.json", "tokenizer.json", "model-00001-of-00002.safetensors", "model-00002-of-00002.safetensors", "model.safetensors.index.json", "pytorch_model.bin", "onnx/model.onnx", "onnx/config.json", "consolidated.safetensors", "tf_model.h5"])?.files)
            .toEqual(["config.json", "tokenizer.json", "model.safetensors.index.json", "model-00001-of-00002.safetensors", "model-00002-of-00002.safetensors"])
        expect(pytorch(["config.json", "pytorch_model.bin"])?.primary).toBe("pytorch_model.bin")
        expect(pytorch(["model.safetensors"])).toBeNull()
    })
    test("a pipeline is each of its parts, in half precision where there is that", () => {
        expect(pytorch(["model_index.json", "everything.safetensors", "unet/config.json", "unet/diffusion_pytorch_model.safetensors", "unet/diffusion_pytorch_model.fp16.safetensors", "vae/config.json", "vae/diffusion_pytorch_model.safetensors", "text_encoder/pytorch_model.bin"])?.files)
            .toEqual(["model_index.json", "unet/config.json", "vae/config.json", "unet/diffusion_pytorch_model.fp16.safetensors", "vae/diffusion_pytorch_model.safetensors", "text_encoder/pytorch_model.bin"])
    })
})

describe("the program a model runs in", () => {
    const python = Bun.which("python3") ?? Bun.which("python")
    const program = (body: string) => Host({ name: "it", command: [python!, "-u", "-c", `import sys, json, time\ndef say(**line): print(json.dumps(line), flush=True)\n${body}`], cwd: scratch(), env: { PATH: process.env.PATH ?? "" } })

    test.skipIf(!python)("answers a piece at a time, and says why it could not", async () => {
        const host = program("for line in sys.stdin:\n  m = json.loads(line)\n  if m['op'] == 'bad': say(id=m['id'], fault={'kind': 'input', 'message': 'no picture'})\n  else: say(id=m['id'], value=1); say(id=m['id'], value=2); say(id=m['id'], end=True)")
        expect(await Array.fromAsync(host.ask({ op: "count" }))).toEqual([1, 2])
        await expect(Array.fromAsync(host.ask({ op: "bad" }))).rejects.toMatchObject({ message: "no picture" })
        await host.close()
    })
    test.skipIf(!python)("dying takes the question with it, in its own last words", async () => {
        const host = program("sys.stdin.readline(); sys.exit('out of everything')")
        await expect(Array.fromAsync(host.ask({ op: "any" }))).rejects.toThrow("out of everything")
        await expect(Array.fromAsync(host.ask({ op: "again" }))).rejects.toThrow("out of everything")
    })
    test.skipIf(!python)("stops when nobody is waiting", async () => {
        const host = program("m = json.loads(sys.stdin.readline())\nsay(id=m['id'], value='on')\ns = json.loads(sys.stdin.readline())\nsay(id=s['id'], end=True)")
        const gone = new AbortController()
        const pieces = host.ask({ op: "long" }, gone.signal)
        expect((await pieces.next()).value).toBe("on")
        gone.abort(new Error("stopped"))
        await expect(pieces.next()).rejects.toThrow("stopped")
        await host.close()
    })

    test("makes what this side says it makes", () => {
        const table = /MAKES = \{([^}]*)\}/.exec(readFileSync(join(PYTHON, "host", "pipelines.py"), "utf-8"))![1]!
        expect(new Set([...table.matchAll(/"([^"]+)":/g)].map(match => match[1]!))).toEqual(new Set(asked.pipelines))
        expect(existsSync(join(PYTHON, "environment", "uv.lock"))).toBe(true)
    })
})
