import type { ModelFit } from "../types"
import type { InstallableRuntime } from "../types"
import { Artifacts, Metadata } from "../catalog"
import { fitFor } from "../fit"
import { asked } from "../python"
import type { HubVariant, HubVerdict } from "./types"

/** What a verdict is reached from: a repository's files and what it says it is for. */
export type Judged = { task: string | null; tags: readonly string[]; files: readonly string[]; architecture: string | null; /** How many numbers its weights hold. */ params?: number | null; sizes?: Readonly<Record<string, number>> }

/** What a GGUF's own header calls the networks llama.cpp cannot talk to, for a repository that names no task. */
const WORDLESS = new Set(["flux", "sd1", "sdxl", "sd3", "lumina2", "qwen_image", "wan", "hyvid", "ltxv", "clip", "whisper", "bert", "nomic-bert", "t5encoder"])

/** What transformers.js is given here, as Hugging Face names the task — the pipelines `TransformersAdapter` loads. */
const PIPELINES = new Set([
    "text-generation", "automatic-speech-recognition", "feature-extraction", "sentence-similarity",
    "image-classification", "image-feature-extraction", "object-detection", "zero-shot-object-detection",
    "mask-generation", "depth-estimation",
])

/** The libraries the Python runtime holds, as a repository is tagged with them. */
const LIBRARIES = ["transformers", "sentence-transformers", "timm", "diffusers"]
/** Weights squeezed or converted in a way that takes a library the Python runtime does not hold. */
const SQUEEZED: Readonly<Record<string, string>> = { mlx: "MLX", awq: "AWQ", gptq: "GPTQ", "compressed-tensors": "compressed-tensors", fp8: "FP8", aqlm: "AQLM", exl2: "EXL2", exl3: "EXL3" }

/**
 * One runtime's claim on a repository. Order is precedence: Kokoro's ONNX
 * would otherwise read as a transformers.js set it cannot run, and Python is
 * last, for what was published for nothing lighter.
 */
type Runner = { runtime: InstallableRuntime; why: string; claims(model: Judged): boolean }

/**
 * Verdict — whether this machine can run a model, read from its files before
 * a byte is downloaded, and in words when it cannot.
 *
 * It predicts what `Acquisition` will download and what an adapter will load,
 * from the same planner (`Artifacts`) the download uses, so a model labelled
 * as running is one the download button can fetch. Loading it is still what
 * proves it.
 */
export function Verdict(opts: { installed(): ReadonlySet<InstallableRuntime> }) {
    const artifacts = Artifacts()
    const metadata = Metadata()
    const onnxSet = (files: readonly string[]) => files.includes("config.json") && artifacts.plan([...files]) !== null

    const RUNNERS: readonly Runner[] = [
        { runtime: "kokoro", why: "a Kokoro voice, through kokoro-js", claims: model => model.tags.includes("kokoro") && model.files.some(file => file.endsWith(".onnx")) },
        { runtime: "llama.cpp", why: "a whole GGUF language model", claims: model => speaks(model) && model.files.some(artifacts.gguf) },
        { runtime: "transformers", why: "a complete ONNX set with a transformers.js pipeline", claims: model => model.task !== null && PIPELINES.has(model.task) && onnxSet(model.files) },
        { runtime: "onnx", why: "a bare ONNX graph, called with raw tensors", claims: model => !model.files.includes("config.json") && model.files.some(file => file === "model.onnx" || file === "onnx/model.onnx") },
        { runtime: "python", why: "as its authors published it, in Python", claims: python },
    ]

    /** What a library here loads, for a task it can be asked. A transformers model for any other task is loaded bare, and asked in JSON. */
    function python(model: Judged): boolean {
        if (squeezed(model) || artifacts.pytorch(model.files) === null) return false
        const library = LIBRARIES.find(name => model.tags.includes(name)) ?? (model.tags.includes("custom_code") ? "transformers" : null)
        return library === "diffusers" ? model.task !== null && asked.pipelines.has(model.task) : library !== null && !(model.task !== null && /-to-(image|video)$/.test(model.task))
    }

    /** Whether its GGUF is a language model at all. */
    function speaks(model: Judged): boolean {
        return metadata.speaks(model.task) && !(model.architecture !== null && WORDLESS.has(model.architecture))
    }

    function runner(model: Judged): Runner | null {
        return RUNNERS.find(candidate => candidate.claims(model)) ?? null
    }

    return {
        /** What would run it, or null when nothing would. */
        runtime: (model: Judged): InstallableRuntime | null => runner(model)?.runtime ?? null,

        /** Whether it runs here, needs a runtime installed first, or cannot yet — and why. */
        of(model: Judged): HubVerdict {
            const found = runner(model)
            if (!found) return { state: "no", why: missing(model, speaks(model)) }
            // A model with more senses than words runs here as its language half, and says so.
            const half = found.runtime === "llama.cpp" && model.task !== null && model.task !== "text-generation"
            const why = half ? "its language half, words in and words out: what it sees or hears is not wired here yet" : found.why
            return opts.installed().has(found.runtime)
                ? { state: "runs", runtime: found.runtime, why: why }
                : { state: "runtime", runtime: found.runtime, why: `${why} — install ${found.runtime} to run it` }
        },

        /**
         * The ways it can be downloaded, with what each costs against this
         * machine's ceiling. The preferred one is what to take when nobody has
         * chosen.
         */
        variants(model: Judged, ceiling: number | null): HubVariant[] {
            const found = runner(model)
            const sizes = model.sizes ?? {}
            const fit = (bytes: number | null): ModelFit => fitFor(bytes, ceiling)
            if (found?.runtime === "llama.cpp") {
                const preferred = artifacts.chat([...model.files], { ...sizes })?.file ?? null
                return model.files.filter(artifacts.gguf).map(file => {
                    const bytes = sizes[file] ?? null
                    return { file: file, label: quantisation(file), bytes: bytes, fit: fit(bytes), preferred: file === preferred }
                }).sort((a, b) => (a.bytes ?? Infinity) - (b.bytes ?? Infinity))
            }
            if (found?.runtime === "transformers") {
                const set = artifacts.plan([...model.files])!
                const bytes = set.files.every(file => sizes[file] !== undefined) ? set.files.reduce((sum, file) => sum + sizes[file]!, 0) : null
                return [{ file: null, label: `ONNX set · ${set.files.length} files`, bytes: bytes, fit: fit(bytes), preferred: true }]
            }
            if (found?.runtime === "python") {
                const { files } = artifacts.pytorch(model.files)!
                const bytes = files.every(file => sizes[file] !== undefined) ? files.reduce((sum, file) => sum + sizes[file]!, 0) : null
                return [{ file: null, label: `PyTorch · ${files.length} files`, bytes: bytes, fit: fit(halved(bytes, model.params ?? null)), preferred: true }]
            }
            if (found) {
                const file = artifacts.preferred([...model.files])
                const bytes = file ? sizes[file] ?? null : null
                return [{ file: null, label: file ?? "Default", bytes: bytes, fit: fit(bytes), preferred: true }]
            }
            return []
        },
    }
}

export type VerdictT = ReturnType<typeof Verdict>

/** Why nothing here runs it, most specific reason first. */
function missing(model: Judged, speaks: boolean): string {
    const task = model.task ? model.task.replaceAll("-", " ") : "untagged"
    const gguf = model.files.filter(file => file.endsWith(".gguf"))
    if (gguf.length > 0 && !speaks) return `a GGUF ${task} model — llama.cpp here runs language models only`
    if (gguf.length > 0) return "its GGUF is split across files, and only whole files load yet"
    if (model.files.some(file => file.endsWith(".onnx"))) return `an ONNX ${task} model — no pipeline for that task yet`
    const how = squeezed(model)
    if (how) return `its weights are in ${how}, which takes a library that is not in the Python runtime`
    const stored = formats(model.files, model.tags)
    if (stored.length > 0) return `${stored.join(" and ")} weights, for a library or a task that nothing here runs yet`
    return "no weight files in the repository"
}

/** What published weights take on the card: two bytes a number, however they were saved. */
export function halved(bytes: number | null, params: number | null): number | null {
    return params === null ? bytes : bytes === null ? params * 2 : Math.min(bytes, params * 2)
}

/** The way its weights were squeezed, when nothing here can read that. */
function squeezed(model: Judged): string | null {
    return Object.entries(SQUEEZED).find(([tag]) => model.tags.includes(tag))?.[1] ?? null
}

/** What a repository's weights are stored as, from its file names and tags. */
export function formats(files: readonly string[], tags: readonly string[]): string[] {
    const found = new Set<string>()
    for (const file of files) {
        const name = file.toLowerCase()
        if (name.endsWith(".gguf")) found.add("gguf")
        else if (name.endsWith(".onnx")) found.add("onnx")
        else if (name.endsWith(".safetensors")) found.add("safetensors")
        else if (/(^|\/)pytorch_model.*\.bin$/.test(name) || name.endsWith(".pt") || name.endsWith(".pth")) found.add("pytorch")
        else if (name.endsWith(".tflite")) found.add("tflite")
        else if (name.includes(".mlmodel") || name.includes(".mlpackage")) found.add("coreml")
    }
    if (tags.includes("mlx")) found.add("mlx")
    return [...found]
}

/** A GGUF file's quantisation, as its name gives it — `Q4_K_M`, `IQ3_XS`, `BF16`. */
function quantisation(file: string): string {
    const match = /[-._](I?Q\d[A-Z0-9_]*|BF16|F16|F32|FP16)\.gguf$/i.exec(file)
    return match ? match[1]!.toUpperCase() : file.split("/").pop()!
}
