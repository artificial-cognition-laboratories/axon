import { existsSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { err } from "@arcforge/err"
import { workerPath } from "@arcforge/platform/packaged"
import type { LoadAs, LoadedWeight, ModelAdapter } from "../adapter"
import type { RuntimesT } from "../runtimes"
import type { TrialAnswering } from "../trial"
import type { CodeT } from "./code"
import { Host } from "./host"

/** The environment and the program a model runs in: beside the bundle in a published install, here in the workspace. */
export const PYTHON = workerPath(import.meta.dir, "model-python", ".")

/** What of this process's surroundings a model's own process is given. The rest may hold secrets, and a model may bring code. */
const PASSED = ["PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR", "TEMP", "TMP", "LD_LIBRARY_PATH", "CUDA_VISIBLE_DEVICES", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR", "SystemRoot", "USERPROFILE", "LOCALAPPDATA", "APPDATA"]

/** What loading says: what it cost, where it is, and anything done to make it fit. */
type Facts = { bytes: number; device: "gpu" | "cpu"; note: string | null }

/**
 * The Python adapter — a repository as its authors published it, run by the
 * libraries they wrote it for: transformers, diffusers, sentence-transformers.
 *
 * Every model is a process of its own. One that runs out of memory or crashes
 * takes only itself, and unloading gives back everything it held, which
 * nothing short of ending the process does.
 */
export function PythonAdapter(opts: { runtimes: RuntimesT; code: CodeT }): ModelAdapter {
    return {
        runtime: "python",
        fits: true,

        /** A directory with settings and PyTorch weights. Asked last: a repository converted for another runtime is that one's. */
        claims(path: string): boolean {
            try {
                if (!statSync(path).isDirectory()) return false
                return ["config.json", "model_index.json"].some(file => existsSync(join(path, file)))
                    && readdirSync(path, { recursive: true, encoding: "utf-8" }).some(file => /\.(safetensors|bin)$/.test(file))
            } catch {
                // Unreadable is not claimed, as every adapter has it: a permission problem is not this runtime's failure.
                return false
            }
        },

        async load(path: string, as?: LoadAs): Promise<LoadedWeight> {
            const python = opts.runtimes.resolve("python")
            if (python === null) throw err("MODEL_RUNTIME_MISSING", { detail: "the Python runtime is not installed — run `axon daemon runtime install python` to add it", context: { runtime: "python", path: path } })
            const code = opts.code.of(path)
            if (code && !code.allowed) throw err("MODEL_LOAD_FAILED", { detail: `${path} brings code of its own (${code.files.join(", ")}), which nobody has allowed to run` })

            const host = Host({ name: "the model", command: [python, "-u", "-m", "host"], cwd: PYTHON, env: surroundings(opts.runtimes.root) })
            let facts: Facts | null = null
            try {
                for await (const said of host.ask({ op: "load", path: path, task: as?.task ?? null, code: code !== null, room: as?.room ?? null })) facts = said as Facts
                if (!facts) throw err("MODEL_LOAD_FAILED", { detail: `${path} loaded without saying what it took` })
            } catch (cause) {
                await host.close()
                throw cause
            }
            return {
                bytes: facts.bytes, device: facts.device, ...(facts.note ? { deviceNote: facts.note } : {}),
                engine: "transform",
                answer: (request, signal) => host.ask({ op: "ask", request: request }, signal) as TrialAnswering,
                async run(): Promise<unknown> {
                    throw err("MODEL_INPUT_INVALID", { detail: "a model that runs in Python is asked through a trial, not as an engine" })
                },
                unload: host.close,
            }
        },
    }
}

/**
 * Nothing is fetched from inside a call: every file it needs was downloaded and checked, and one that is missing should say so.
 * Hub kernels are compiled code from other repositories, which the library would fetch and run by itself to go faster.
 */
function surroundings(root: string): Record<string, string> {
    const passed = Object.fromEntries(PASSED.flatMap(name => process.env[name] !== undefined ? [[name, process.env[name]]] : []))
    return { ...passed, HF_HOME: join(root, "python", "home"), HF_HUB_OFFLINE: "1", TRANSFORMERS_OFFLINE: "1", USE_HUB_KERNELS: "NO", HF_HUB_DISABLE_TELEMETRY: "1", DO_NOT_TRACK: "1", PYTHONDONTWRITEBYTECODE: "1", TOKENIZERS_PARALLELISM: "false", PYTORCH_ALLOC_CONF: "expandable_segments:True" }
}
