import { existsSync, statSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { Artifacts } from "./catalog"
import { Conversation, Generation } from "./generation"
import type { AxonEngineRequest } from "@arcforge/types"
import { err } from "@arcforge/err"
import type { LoadedWeight, ModelAdapter } from "./adapter"
import type { RuntimesT } from "./runtimes"
import { optionalImport, optionalResolve } from "./optional"
import { sound } from "./sound"
import { Offload, type Device, type OffloadT, type TaskName, type VisionLibrary, type VisionTask } from "./vision"

/**
 * The transformers.js adapter — a model REPOSITORY, not a weight.
 *
 * ── Why this exists beside the raw ONNX adapter ─────────────────────────────
 *
 * An ONNX graph has no notion of a prompt. It has typed input tensors with
 * fixed names, and turning "hello" into them is per-family work: a tokeniser
 * for a text model, a phonemiser and a style vector for Kokoro, a mel
 * spectrogram for Whisper. The raw adapter refuses text for exactly that
 * reason and reports the graph's real input names.
 *
 * transformers.js is that missing half, and it is not ours to write. Its
 * `pipeline()` reads the `tokenizer.json`, `preprocessor_config.json` and
 * `config.json` that ship INSIDE the repository, so support for a new
 * architecture arrives as a Hugging Face release rather than as per-model code
 * here. That is the whole reason to adopt it over hand-rolled processors: the
 * tail of model families is endless and it is somebody else's tail.
 *
 * ── Why it claims a directory ───────────────────────────────────────────────
 *
 * Every other adapter claims a file. This one claims the materialised tree the
 * store now builds for a set, because a tokeniser beside its weights is the
 * unit that can actually answer a question. `Adapters.for()` asks each adapter
 * in order and a directory is simply a path the file-based ones decline, so no
 * routing logic had to learn about the distinction.
 *
 * ── Why the import is lazy ──────────────────────────────────────────────────
 *
 * Same posture as the other two: an optional dependency reports its absence
 * honestly rather than crashing at import, so a CLI installed by someone who
 * never runs a local model does not carry it.
 */
export function TransformersAdapter(runtimes?: RuntimesT): ModelAdapter {
    const artifacts = Artifacts()
    let runtime: Promise<TransformersModule | null> | null = null
    /** The thread image weights run on — one for every weight, started by the first. */
    let offload: OffloadT | null = null

    async function load(): Promise<TransformersModule | null> {
        runtime ??= runtimes
            ? runtimes.import("transformers") as Promise<TransformersModule | null>
            : optionalImport("@huggingface/transformers").then(module => module as TransformersModule | null)
        const result = await runtime
        if (!result) runtime = null
        return result
    }

    /** The library's entry point, or null when it is not installed. */
    function entry(): string | null {
        return runtimes ? runtimes.resolve("transformers") : optionalResolve("@huggingface/transformers")
    }

    return {
        runtime: "transformers",

        /**
         * A DIRECTORY holding a config, which is what a pipeline can open.
         *
         * `config.json` rather than the presence of a weight: a directory of
         * `.onnx` files with no config is exactly the case the raw adapter
         * serves, and claiming it here would replace a working tensor call
         * with a pipeline that cannot construct itself.
         */
        claims(path: string): boolean {
            try {
                if (!statSync(path).isDirectory()) return false
            } catch {
                // Unreadable is NOT claimed, for the reason the ONNX adapter
                // gives: a permissions problem must not become a load failure
                // attributed to the wrong runtime.
                return false
            }
            if (!existsSync(join(path, "config.json"))) return false
            const directory = existsSync(join(path, "onnx")) ? join(path, "onnx") : path
            return readdirSync(directory).some(file => file.endsWith(".onnx"))
        },

        async load(path: string): Promise<LoadedWeight> {
            const missing = () => err("MODEL_RUNTIME_MISSING", {
                detail: "@huggingface/transformers is not installed — run `axon daemon runtime install transformers` to run model repositories locally",
                context: { runtime: "transformers", path: path },
            })
            const task = taskFor(path)
            // Image tasks load in a worker, which imports the library itself:
            // this thread never holds a weight it would then run native work for.
            if (task === "image-feature-extraction" || task === "mask-generation" || task === "depth-estimation") {
                const library = entry()
                if (library === null) throw missing()
                offload ??= Offload({ library: library })
                return await vision(offload, path, task)
            }

            const module = await load()
            if (!module) throw missing()
            const transformers: TransformersModule = module

            /*
             * Local only, and told so explicitly.
             *
             * transformers.js reaches for the Hugging Face hub by default when
             * a file is missing. The daemon has already downloaded and VERIFIED
             * every file this needs; letting the library fetch a replacement
             * would put unverified bytes beside verified ones and make the
             * store's content-addressing a claim rather than a fact. A missing
             * file must fail loudly here.
             */
            transformers.env.allowRemoteModels = false
            transformers.env.allowLocalModels = true

            let pipe: Pipeline
            try {
                const directory = existsSync(join(path, "onnx")) ? join(path, "onnx") : path
                const dtype = artifacts.dtype(readdirSync(directory))
                pipe = await transformers.pipeline(task, path, { local_files_only: true, dtype: dtype })
            } catch (cause) {
                // Claimed and unloadable is a FAULT, distinct from not
                // claiming: a repository missing its tokeniser must not look
                // like an unsupported format.
                throw err("MODEL_LOAD_FAILED", {
                    detail: `${path} — ${cause instanceof Error ? cause.message : String(cause)}`,
                    context: { runtime: "transformers", path: path, task: task },
                    cause,
                })
            }

            const generative = task === "text-generation"
            /** The rate a speech model hears at — its feature extractor's, never assumed. */
            const hears = task === "automatic-speech-recognition" ? hearingRate(path) : null
            const limit = task === "automatic-speech-recognition" ? recogniser(path)!.tokensPerSecond : null

            /**
             * One call through the pipeline.
             *
             * A named closure for the reason every verb in this package is
             * one: the handle is invoked DETACHED, so a sibling reached
             * through `this` is undefined.
             */
            async function call(input: unknown, opts?: Record<string, unknown>): Promise<unknown> {
                if (IMAGE_TASKS.has(task)) {
                    const { images, extras } = imageCall(transformers, task, input)
                    try {
                        return plain(await pipe(images as never, ...(extras.length > 0 ? extras : [opts]) as never[]))
                    } catch (cause) {
                        throw err("MODEL_RUN_FAILED", { cause, context: { runtime: "transformers", path: path, task: task } })
                    }
                }
                const payload = task === "automatic-speech-recognition"
                    ? typeof input === "string" ? await samples(input) : sound.resample(sound.decode(input, task), hears!)
                    : input
                // At least a few tokens: a half-second "no" is still a word or two.
                const capped = limit !== null && payload instanceof Float32Array && opts?.max_new_tokens === undefined
                    ? { ...opts, max_new_tokens: Math.max(4, Math.ceil(payload.length / hears! * limit)) }
                    : opts
                try {
                    return plain(await pipe(payload as never, capped as never))
                } catch (cause) {
                    /*
                     * Wrapped, because a third-party error has no code.
                     *
                     * The daemon's socket carries an AxonError's code so a
                     * caller sees what a local caller would; anything else
                     * arrives as the generic "not wired" fallback. A library
                     * throwing a plain Error therefore reads to a user as a
                     * daemon that has not been built, which is a lie about
                     * both the daemon and the failure.
                     */
                    throw err("MODEL_RUN_FAILED", {
                        detail: `${path} — ${cause instanceof Error ? cause.message : String(cause)}`,
                        context: { runtime: "transformers", path: path, task: task },
                        cause,
                    })
                }
            }

            return {
                /**
                 * The task's own bytes are not reported by the library, so the
                 * directory is measured. An approximation, and an honest one:
                 * the weights dominate, and over-reporting slightly is the safe
                 * direction for an admission check.
                 */
                bytes: sizeOf(path),

                engine: generative ? "generate" : "transform",

                ...(generative
                    ? {
                        chat(request: AxonEngineRequest) {
                            return Generation({
                                model: path,
                                request: request,
                                run: async (onText, signal) => {
                                    const stopping = new transformers.InterruptableStoppingCriteria()
                                    const interrupt = () => stopping.interrupt()
                                    signal.addEventListener("abort", interrupt, { once: true })
                                    let tokens = 0
                                    try {
                                        signal.throwIfAborted()
                                        const streamer = new transformers.TextStreamer(pipe.tokenizer, {
                                            skip_prompt: true,
                                            callback_function: onText,
                                            token_callback_function: (chunk: unknown[]) => { tokens += chunk.length },
                                        })
                                        await pipe(Conversation({ messages: request.messages }).messages() as never, {
                                            streamer: streamer,
                                            stopping_criteria: [stopping],
                                            ...(request.maxTokens !== undefined ? { max_new_tokens: request.maxTokens } : {}),
                                            ...(request.temperature !== undefined ? { temperature: request.temperature, do_sample: request.temperature > 0 } : {}),
                                            ...(request.topP !== undefined ? { top_p: request.topP } : {}),
                                        } as never)
                                        signal.throwIfAborted()
                                        return request.maxTokens !== undefined && tokens >= request.maxTokens ? "length" : "end"
                                    } finally { signal.removeEventListener("abort", interrupt) }
                                },
                            }).stream()
                        },
                        async generate(request: { prompt: string; maxTokens?: number; temperature?: number }): Promise<string> {
                            const out = await call(request.prompt, {
                                ...(request.maxTokens !== undefined ? { max_new_tokens: request.maxTokens } : {}),
                                ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
                            })
                            return text(out)
                        },
                    }
                    : { transform: call }),

                run: call,

                async unload(): Promise<void> {
                    await pipe.dispose?.()
                },
            }
        },
    }
}

/**
 * Load a vision task, on the GPU when this machine offers one.
 *
 * WebGPU first — it reaches the card over Vulkan with no CUDA install, and a
 * dense encoder is ~20× faster there. When the runtime cannot open a GPU the
 * weight loads on the CPU, and SAYS so: `device` is on the weight and on the
 * resident record, and the refusal is kept as `deviceNote`. A perception
 * stack running at a twentieth of the speed it was sized for must be able to
 * find out why.
 */
async function vision(offload: OffloadT, path: string, task: TaskName): Promise<LoadedWeight> {
    let device: Device = "gpu"
    let note: string | undefined
    let loaded: VisionTask
    try {
        loaded = await offload.load(task, path, "gpu")
    } catch (cause) {
        device = "cpu"
        note = `no GPU: ${cause instanceof Error ? cause.message : String(cause)}`
        try {
            loaded = await offload.load(task, path, "cpu")
        } catch (failure) {
            throw err("MODEL_LOAD_FAILED", { detail: `${path} — ${failure instanceof Error ? failure.message : String(failure)} (${note})`, context: { runtime: "transformers", path: path, task: task }, cause: failure })
        }
    }

    const call = async (input: unknown): Promise<unknown> => {
        try {
            return await loaded.call(input)
        } catch (cause) {
            // Input faults keep their own code: a wrong-sized image is the
            // caller's to fix, not a model that failed.
            if ((cause as { code?: string })?.code) throw cause
            throw err("MODEL_RUN_FAILED", { detail: `${path} — ${cause instanceof Error ? cause.message : String(cause)}`, context: { runtime: "transformers", path: path, task: task }, cause })
        }
    }

    return {
        bytes: sizeOf(path),
        engine: "transform",
        device: device,
        ...(note ? { deviceNote: note } : {}),
        transform: call,
        run: call,
        unload: () => loaded.dispose(),
    }
}

/**
 * A library object, as data a caller can actually read.
 *
 * transformers.js returns its own `Tensor` for embeddings, which carries a
 * typed array behind several layers of runtime bookkeeping. Handed straight to
 * `JSON.stringify` — which is exactly what happens when it crosses the daemon's
 * socket — that became `{"ort_tensor":{"cpuData":{"0":5.42,"1":-0.08,…}}}`: an
 * index-keyed object of nine hundred entries, technically the vector and
 * useless as one.
 *
 * So a tensor becomes `{ dims, data }` with a real array. Anything else is
 * passed through untouched: the contract is that this package does not
 * interpret what a model's output MEANS, and turning a shape into readable
 * data is not interpreting it.
 */
function plain(out: unknown): unknown {
    const tensor = out as { dims?: unknown; data?: unknown; ort_tensor?: { dims?: unknown; cpuData?: unknown } }
    const dims = tensor?.dims ?? tensor?.ort_tensor?.dims
    const data = tensor?.data ?? tensor?.ort_tensor?.cpuData
    if (Array.isArray(dims) && ArrayBuffer.isView(data)) {
        return { dims: dims, data: Array.from(data as unknown as ArrayLike<number>) }
    }
    return out
}

/**
 * Decode an audio file to the samples a speech pipeline wants.
 *
 * ── Why the adapter does this ───────────────────────────────────────────────
 *
 * transformers.js cannot read audio in Node: it decodes through `AudioContext`,
 * which only exists in a browser, and its own guidance is that samples should
 * be passed in already decoded. Left alone, `axon daemon run <whisper> -p
 * recording.wav` fails with a message about a Web API — true, and useless to
 * someone holding a file.
 *
 * A path is the only thing a keybind, a CLI or a socket CAN pass, so decoding
 * belongs on this side of the boundary. Doing it here rather than in the daemon
 * keeps it where the requirement is: this is a fact about how speech pipelines
 * are called, not about how models are managed.
 *
 * ── Why ffmpeg ──────────────────────────────────────────────────────────────
 *
 * Whisper wants 16kHz mono float32, and a recording is whatever the microphone
 * or the download happened to be — 44.1kHz stereo in the common case. Parsing
 * WAV by hand would cover one container and silently mishandle the rest;
 * ffmpeg resamples, downmixes and decodes every format, and it is already on
 * any machine that plays media. Its absence is reported as the missing tool it
 * is rather than as a model failure.
 */
async function samples(path: string): Promise<Float32Array> {
    if (!existsSync(path)) {
        throw err("MODEL_INPUT_INVALID", {
            detail: `${path} is not a file — a speech model takes a path to audio`,
            context: { runtime: "transformers", path: path },
        })
    }

    const decoded = Bun.spawn({ windowsHide: true,
        // f32le mono at 16k: the pipeline's expected shape, produced by the
        // decoder rather than corrected afterwards.
        cmd: ["ffmpeg", "-v", "error", "-i", path, "-f", "f32le", "-ac", "1", "-ar", "16000", "-"],
        stdout: "pipe",
        stderr: "pipe",
    })

    const [raw, problem, code] = await Promise.all([
        new Response(decoded.stdout).arrayBuffer(),
        new Response(decoded.stderr).text(),
        decoded.exited,
    ]).catch(() => [null, "", -1] as const)

    if (code !== 0 || !raw) {
        throw err("MODEL_INPUT_INVALID", {
            detail: raw === null
                ? "ffmpeg is not installed — decoding audio for a speech model needs it"
                : `${path} could not be decoded — ${problem.trim().split("\n").pop() ?? "ffmpeg failed"}`,
            context: { runtime: "transformers", path: path },
        })
    }

    return new Float32Array(raw)
}

/**
 * Which pipeline a repository wants, from what it declares about itself.
 *
 * `config.json` carries the architecture, and transformers.js keys everything
 * off the same file — so this reads the repository's own claim rather than
 * guessing from a name. Falling back to feature extraction is deliberate: it
 * is the task that works for any encoder, so an architecture this does not
 * recognise degrades to embeddings instead of failing to load at all.
 */
export function taskFor(path: string): PipelineTask {
    const config = read(join(path, "config.json"))
    const architectures = Array.isArray(config?.architectures) ? config.architectures.map(String) : []
    const kind = String(config?.model_type ?? "").toLowerCase()
    const arch = architectures.join(" ").toLowerCase()

    if (recogniser(path)) return "automatic-speech-recognition"
    if (arch.includes("forcausallm")) return "text-generation"
    if (arch.includes("forconditionalgeneration")) throw err("MODEL_NO_RUNTIME", { detail: `${path} is an encoder-decoder model; conversational generation requires a causal language model` })
    const visual = existsSync(join(path, "preprocessor_config.json"))
    if (visual) {
        // A promptable segmenter: an image and points in, a region per point out.
        if (kind === "sam2" || kind === "sam") return "mask-generation"
        // A monocular depth model: an image in, how near each part of it is out.
        if (kind.includes("depth") || arch.includes("fordepthestimation")) return "depth-estimation"
        if (kind.includes("owl") && arch.includes("forobjectdetection")) return "zero-shot-object-detection"
        if (arch.includes("forobjectdetection")) return "object-detection"
        if (arch.includes("imageclassification")) return "image-classification"

        /*
         * An image encoder with no text half — DINOv2, ViT — produces image
         * embeddings. One that ALSO carries a tokenizer (CLIP, SigLIP) can
         * embed either modality, and which one a caller means is not written
         * anywhere in the directory. Guessing would return vectors from the
         * wrong tower, which look exactly like right ones.
         */
        if (existsSync(join(path, "tokenizer.json"))) {
            throw err("MODEL_NO_RUNTIME", {
                detail: `${path} encodes both images and text (${kind}); which one a call means is ambiguous, so it is refused rather than guessed`,
                context: { runtime: "transformers", modelType: kind },
            })
        }
        return "image-feature-extraction"
    }

    /*
     * Speech SYNTHESIS is refused, not degraded.
     *
     * The fallback below is a real degradation for an unrecognised ENCODER:
     * feature extraction is what any encoder can do, so an architecture this
     * does not know still produces embeddings rather than failing to load.
     *
     * That reasoning does not reach a text-to-speech model. Kokoro declares
     * `style_text_to_speech_2`, transformers.js has no pipeline for it, and
     * running it as an encoder would load cleanly and return vectors that mean
     * nothing — a wrong answer wearing the shape of a right one, which is the
     * one failure worth refusing outright. Kokoro needs `kokoro-js`, which
     * carries the phonemiser transformers.js does not ship.
     */
    if (kind.includes("text_to_speech") || kind.includes("vits") || kind.includes("bark")) {
        throw err("MODEL_NO_RUNTIME", {
            detail: `${path} is a speech-synthesis model (${kind}) — `
                + `no runtime on this machine can execute one yet`,
            context: { runtime: "transformers", modelType: kind },
        })
    }

    return "feature-extraction"
}

/** The sampling rate a speech model's feature extractor declares. Absent is a broken repository, not 16 kHz. */
function hearingRate(path: string): number {
    const rate = read(join(path, "preprocessor_config.json"))?.sampling_rate
    if (typeof rate !== "number" || !(rate > 0)) throw err("MODEL_LOAD_FAILED", { detail: `${path} is a speech model whose preprocessor_config.json declares no sampling_rate` })
    return rate
}

function read(path: string): Record<string, unknown> {
    try {
        return JSON.parse(require("node:fs").readFileSync(path, "utf-8")) as Record<string, unknown>
    } catch (cause) {
        throw err("MODEL_LOAD_FAILED", { detail: `model config could not be read: ${path}`, cause: cause })
    }
}

/** Total bytes under a directory, one level of recursion at a time. */
function sizeOf(path: string): number {
    let total = 0
    for (const entry of readdirSync(path, { withFileTypes: true })) {
        const child = join(path, entry.name)
        total += entry.isDirectory() ? sizeOf(child) : statSync(child).size
    }
    return total
}

/**
 * The text out of whatever shape a pipeline returned.
 *
 * Generation returns `[{ generated_text }]`, transcription returns `{ text }`,
 * and neither is worth a caller's knowledge. Anything else is handed back as
 * JSON rather than coerced to "[object Object]".
 */
function text(out: unknown): string {
    if (typeof out === "string") return out
    const first = Array.isArray(out) ? out[0] : out
    const record = first as { generated_text?: unknown; text?: unknown } | null
    if (record && typeof record.generated_text === "string") return record.generated_text
    if (record && typeof record.text === "string") return record.text
    return JSON.stringify(out)
}

type PipelineTask =
    | "text-generation"
    | "automatic-speech-recognition"
    | "feature-extraction"
    | "image-classification"
    | "image-feature-extraction"
    | "object-detection"
    | "zero-shot-object-detection"
    | "mask-generation"
    | "depth-estimation"

/** Tasks whose input is an image, which crosses the socket as an ImageInput. */
const IMAGE_TASKS = new Set<PipelineTask>(["image-classification", "object-detection", "zero-shot-object-detection"])

type Pipeline = ((input: never, ...opts: never[]) => Promise<unknown>) & { tokenizer: unknown; dispose?(): Promise<void> }

/**
 * The slice of `@huggingface/transformers` this uses.
 *
 * Declared locally rather than imported as a type, because the package is
 * OPTIONAL — a type import would make the build require what the runtime
 * deliberately does not.
 */
type TransformersModule = VisionLibrary & {
    TextStreamer: new (tokenizer: unknown, opts: { skip_prompt: boolean; callback_function(text: string): void; token_callback_function(tokens: unknown[]): void }) => unknown
    InterruptableStoppingCriteria: new () => { interrupt(): void }
    pipeline(task: string, model: string, opts?: Record<string, unknown>): Promise<Pipeline>
    env: { allowRemoteModels: boolean; allowLocalModels: boolean }
}

/**
 * An image call's arguments, from what crossed the socket.
 *
 * `ImageInput` (see @arcforge/types) or an array of them — a batch of crops is
 * the common perception call. Zero-shot detection also needs the words it is
 * looking for, so it takes `{ images, labels }`.
 *
 * Any of them may say `threshold`, the surest it must be of something to speak
 * of it, in `{ images, threshold }`. Left out, the library's own hides a good
 * deal of what a model saw.
 *
 * Anything else is refused at the seam: a malformed image handed to the
 * library fails deep inside it with a message about tensors, far from the
 * caller that sent the wrong thing.
 */
function imageCall(transformers: TransformersModule, task: PipelineTask, input: unknown): { images: unknown; extras: unknown[] } {
    const toRaw = (value: unknown): unknown => {
        const image = value as { kind?: unknown; width?: unknown; height?: unknown; channels?: unknown; data?: unknown }
        if (image?.kind !== "image" || typeof image.width !== "number" || typeof image.height !== "number" || image.channels !== 3 || typeof image.data !== "string") {
            throw err("MODEL_INPUT_INVALID", { detail: `${task} expects an ImageInput { kind: "image", width, height, channels: 3, data: base64 }`, context: { task: task } })
        }
        const bytes = Buffer.from(image.data, "base64")
        if (bytes.length !== image.width * image.height * 3) {
            throw err("MODEL_INPUT_INVALID", { detail: `ImageInput holds ${bytes.length} bytes, expected ${image.width}×${image.height}×3`, context: { task: task } })
        }
        return new transformers.RawImage(new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength), image.width, image.height, 3)
    }
    const many = (value: unknown) => (Array.isArray(value) ? value.map(toRaw) : toRaw(value))

    if (task === "zero-shot-object-detection") {
        const call = input as { images?: unknown; labels?: unknown; threshold?: unknown }
        if (!Array.isArray(call?.labels) || call.labels.some(label => typeof label !== "string")) {
            throw err("MODEL_INPUT_INVALID", { detail: "zero-shot detection takes { images, labels: string[] }", context: { task: task } })
        }
        return { images: many(call.images), extras: [call.labels, ...limit(call)] }
    }
    return typeof input === "object" && input !== null && "images" in input ? { images: many(input.images), extras: limit({ threshold: "threshold" in input ? input.threshold : undefined }) } : { images: many(input), extras: [] }
}

/** What to hide, as the library is told it. */
function limit(call: { threshold?: unknown }): [{ threshold: number }] | [] {
    return typeof call.threshold === "number" ? [{ threshold: call.threshold }] : []
}

/**
 * Speech recognisers transformers.js runs as `automatic-speech-recognition`,
 * by the name in their config. Moonshine beside Whisper because its cost
 * follows the length of the sound, where Whisper pads every call to 30 s.
 *
 * `tokensPerSecond`: the most a recogniser may write for each second of
 * sound, or null for no cap. Moonshine's authors cap it at 6.5: past that it
 * is not transcribing but looping — "okay okay okay okay okay okay" from a
 * second of murmur, measured here. Whisper's own decoder stops itself.
 */
const RECOGNISERS = {
    whisper: { tokensPerSecond: null },
    moonshine: { tokensPerSecond: 6.5 },
} as const satisfies Record<string, { tokensPerSecond: number | null }>

/** The recogniser a repository is, by its config's model type or architectures; null when it is none. */
function recogniser(path: string): (typeof RECOGNISERS)[keyof typeof RECOGNISERS] | null {
    const config = read(join(path, "config.json"))
    const architectures = Array.isArray(config?.architectures) ? config.architectures.map(String) : []
    const named = `${String(config?.model_type ?? "")} ${architectures.join(" ")}`.toLowerCase()
    const found = (Object.keys(RECOGNISERS) as Array<keyof typeof RECOGNISERS>).find(name => named.includes(name))
    return found ? RECOGNISERS[found] : null
}
