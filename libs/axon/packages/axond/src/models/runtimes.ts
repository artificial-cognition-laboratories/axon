import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { copyFile, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { err } from "@arcforge/err"
import { PYTHON } from "./python"
import type { InstallableRuntime } from "./types"

type RuntimeId = InstallableRuntime

/** A package from npm, loaded into the daemon. */
type PackageSpec = {
    kind: "package"
    package: string
    version: string
    module: string
    /**
     * Dependencies held to another runtime's version. Every runtime here
     * loads into the one daemon process, and a native library loads once per
     * process: two onnxruntimes there is a crash at import, not a choice.
     */
    aligned?: Record<string, RuntimeId>
}
/** A Python of its own with everything locked, which models are run in beside the daemon. */
type EnvironmentSpec = { kind: "environment"; package: string; version: string }
type RuntimeSpec = PackageSpec | EnvironmentSpec

const SPECS: Record<RuntimeId, RuntimeSpec> = {
    onnx: { kind: "package", package: "onnxruntime-node", version: "1.29.0", module: "onnxruntime-node" },
    "llama.cpp": { kind: "package", package: "node-llama-cpp", version: "3.20.0", module: "node-llama-cpp" },
    transformers: { kind: "package", package: "@huggingface/transformers", version: "4.2.0", module: "@huggingface/transformers" },
    // kokoro-js asks for transformers ^3, whose onnxruntime is older than the transformers runtime's. It runs on 4.
    kokoro: { kind: "package", package: "kokoro-js", version: "1.2.1", module: "kokoro-js", aligned: { "@huggingface/transformers": "transformers" } },
    python: { kind: "environment", package: "PyTorch, transformers and diffusers", get version() { return locked() } },
}

export type RuntimeState = {
    id: RuntimeId
    package: string
    version: string
    installed: boolean
    path: string
    /** While it is being installed, the last thing that said, which may be nothing yet. Null otherwise. */
    installing: string | null
}

type Ran = { ok: boolean; output: string }
export type RuntimesOpts = {
    root?: string
    run?: (command: string[], cwd: string, env: Record<string, string>) => Promise<Ran>
}

/**
 * Runtimes — optional native/local inference packages, owned by Axon rather
 * than the package manager that installed the CLI. Every environment is
 * versioned and lives below ~/.axon/runtimes; interrupted installs remain in
 * staging and never read as usable.
 */
export function Runtimes(opts: RuntimesOpts = {}) {
    const root = opts.root ?? process.env.AXON_RUNTIMES_DIR ?? join(homedir(), ".axon", "runtimes")
    const staging = join(root, ".staging")
    const installing = new Map<RuntimeId, { work: Promise<RuntimeState>; said: string }>()

    function directory(id: RuntimeId): string {
        return join(root, id.replace(".", "-"), SPECS[id].version)
    }

    /** What is there once it is installed, and not before. */
    function mark(id: RuntimeId): string {
        const spec = SPECS[id]
        return spec.kind === "package" ? join(directory(id), "node_modules", ...spec.module.split("/")) : interpreter(directory(id))
    }

    function installed(id: RuntimeId): RuntimeState {
        const { package: name, version } = SPECS[id]
        return { id: id, package: name, version: version, installed: existsSync(mark(id)), path: directory(id), installing: installing.get(id)?.said ?? null }
    }

    async function execute(id: RuntimeId, command: string[], cwd: string, env: Record<string, string>): Promise<Ran> {
        if (opts.run) return opts.run(command, cwd, env)
        const child = Bun.spawn(command, { windowsHide: true, cwd: cwd, env: { ...process.env, ...env }, stdin: "ignore", stdout: "pipe", stderr: "pipe" })
        let output = ""
        const hear = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
            const decoder = new TextDecoder()
            for await (const chunk of stream) {
                output += decoder.decode(chunk, { stream: true })
                const at = installing.get(id)
                if (at) at.said = output.trimEnd().split("\n").at(-1)!.trim()
            }
        }
        const [code] = await Promise.all([child.exited, hear(child.stdout), hear(child.stderr)])
        return { ok: code === 0, output: output }
    }

    /** Put everything it needs into `pending`. */
    async function fill(id: RuntimeId, pending: string): Promise<Ran> {
        const spec = SPECS[id]
        if (spec.kind === "package") {
            await writeFile(join(pending, "package.json"), JSON.stringify({
                private: true,
                name: `axon-runtime-${id.replace(".", "-")}`,
                dependencies: { [spec.package]: spec.version },
                ...(spec.aligned ? { overrides: Object.fromEntries(Object.entries(spec.aligned).map(([name, runtime]) => [name, SPECS[runtime].version])) } : {}),
            }, null, 2) + "\n")
            return execute(id, [process.execPath, "install", "--production"], pending, {})
        }
        const uv = opts.run ? "uv" : Bun.which("uv")
        if (!uv) throw err("MODEL_RUNTIME_INSTALL_FAILED", { detail: "the Python runtime is installed by uv, which is not on this machine — get it from https://docs.astral.sh/uv, then try again", context: { runtime: id } })
        for (const file of ["pyproject.toml", "uv.lock"]) await copyFile(join(PYTHON, "environment", file), join(pending, file))
        // Compiled now, once: it takes longer to do that on every start than to load most models.
        return execute(id, [uv, "sync", "--project", pending, "--locked", "--no-install-project", "--no-progress", "--compile-bytecode"], pending, { UV_PROJECT_ENVIRONMENT: join(pending, ".venv"), UV_HTTP_TIMEOUT: "120" })
    }

    async function put(id: RuntimeId): Promise<RuntimeState> {
        const spec = SPECS[id]
        await mkdir(staging, { recursive: true })
        const pending = await mkdtemp(join(staging, `${id.replace(".", "-")}-`))
        try {
            const result = await fill(id, pending)
            if (!result.ok) {
                throw err("MODEL_RUNTIME_INSTALL_FAILED", {
                    detail: `could not install ${spec.package}@${spec.version}: ${result.output.trim().slice(-2000) || "the installer said nothing"}`,
                    context: { runtime: id, package: spec.package },
                })
            }
            await writeFile(join(pending, "manifest.json"), JSON.stringify({
                id: id, ...spec, installedAt: new Date().toISOString(), platform: process.platform, arch: process.arch,
            }, null, 2) + "\n")
            const target = directory(id)
            await mkdir(join(root, id.replace(".", "-")), { recursive: true })
            await rm(target, { recursive: true, force: true })
            await rename(pending, target)
            if (!existsSync(mark(id))) {
                throw err("MODEL_RUNTIME_INSTALL_FAILED", { detail: `${spec.package} installed but was not found in ${target}`, context: { runtime: id, package: spec.package, target: target } })
            }
            return { ...installed(id), installing: null }
        } finally {
            await rm(pending, { recursive: true, force: true })
        }
    }

    async function install(id: RuntimeId): Promise<RuntimeState> {
        const ready = installed(id)
        if (ready.installed) return ready
        const inFlight = installing.get(id)
        if (inFlight) return inFlight.work
        const entry = { work: put(id), said: "" }
        installing.set(id, entry)
        try { return await entry.work } finally { installing.delete(id) }
    }

    /** What to load or to run: a package's entry point, or an environment's Python. Null when it is not installed. */
    function resolve(id: RuntimeId): string | null {
        const spec = SPECS[id]
        if (!installed(id).installed) return null
        if (spec.kind === "environment") return interpreter(directory(id))
        try {
            // Resolve from the Axon-owned runtime project, never from the
            // mise/npm tree that installed the main CLI.
            return Bun.resolveSync(spec.module, directory(id))
        } catch (cause) {
            throw err("MODEL_RUNTIME_INSTALL_FAILED", { detail: `installed ${id} runtime could not be resolved: ${cause instanceof Error ? cause.message : String(cause)}` })
        }
    }

    return {
        get root() { return root },
        state(): RuntimeState[] { return (Object.keys(SPECS) as RuntimeId[]).map(installed) },
        /** The package and version a runtime renders with, e.g. `kokoro-js@1.2.1`. */
        version(id: RuntimeId): string { return `${SPECS[id].package}@${SPECS[id].version}` },
        install: install,
        async remove(id: RuntimeId): Promise<boolean> {
            if (!installed(id).installed) return false
            await rm(directory(id), { recursive: true, force: true })
            return true
        },
        resolve: resolve,
        async import(id: RuntimeId): Promise<unknown | null> {
            const entrypoint = resolve(id)
            if (entrypoint === null) return null
            try {
                return await import(pathToFileURL(entrypoint).href)
            } catch (cause) {
                throw err("MODEL_RUNTIME_INSTALL_FAILED", { detail: `installed ${id} runtime could not be imported: ${cause instanceof Error ? cause.message : String(cause)}` })
            }
        },
    }
}

export type RuntimesT = ReturnType<typeof Runtimes>

function interpreter(directory: string): string {
    return process.platform === "win32" ? join(directory, ".venv", "Scripts", "python.exe") : join(directory, ".venv", "bin", "python")
}

let lock: string | null = null
/** The Python environment's version is what is in its lock: any change to that is another environment. */
function locked(): string {
    return lock ??= createHash("sha256").update(readFileSync(join(PYTHON, "environment", "uv.lock"))).digest("hex").slice(0, 12)
}
