import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { err } from "@arcforge/err"
import type { LoadedWeight, ModelAdapter } from "./adapter"
import { Artifacts } from "./catalog"
import type { RuntimesT } from "./runtimes"
import { optionalImport } from "./optional"
import { sound } from "./sound"

/** What `kokoro-js` is, as far as this adapter calls it. */
type KokoroModule = {
    env: { allowRemoteModels: boolean; allowLocalModels: boolean; localModelPath: string }
    KokoroTTS: {
        from_pretrained(path: string, opts: { dtype: string; device: "cpu" | "webgpu" }): Promise<{
            voices: Record<string, unknown>
            generate(text: string, opts: { voice: string; speed?: number }): Promise<{ audio: Float32Array; sampling_rate: number }>
        }>
    }
}

/** The voice spoken in when a call names none: Kokoro's own default, and its best-rated. */
const VOICE = "af_heart"

/**
 * Said once at load, on the GPU: its first calls compile shaders for each new
 * length of input (2 s for the first, measured on an RTX 2080 Ti), and a
 * listener must never be the one who waits for that. Short, middling and long.
 */
const WARM = ["Okay.", "Sure, I can do that for you.", "I can still hear you, even with a little static on the line today."]

/**
 * Kokoro — speech synthesis: text in, a voice out.
 *
 * Its own runtime because transformers.js has no pipeline for it: Kokoro
 * needs a phonemiser to turn text into the sounds it was trained on, and
 * `kokoro-js` carries one. It claims ONLY Kokoro repositories, and is asked
 * before transformers.js, which refuses them outright.
 *
 * Fully local: weights from the store, voices from the package itself.
 * Remote fetching is switched off, so a missing file is an error rather than
 * a download from inside a call.
 */
export function KokoroAdapter(runtimes?: RuntimesT): ModelAdapter {
    const artifacts = Artifacts()
    let runtime: Promise<KokoroModule | null> | null = null

    async function library(): Promise<KokoroModule> {
        runtime ??= (runtimes ? runtimes.import("kokoro") : optionalImport("kokoro-js")).then(module => module as KokoroModule | null)
        const loaded = await runtime
        if (!loaded) {
            runtime = null
            throw err("MODEL_RUNTIME_MISSING", { detail: "kokoro-js is not installed — run `axon daemon runtime install kokoro` to speak locally", context: { runtime: "kokoro" } })
        }
        loaded.env.allowRemoteModels = false
        loaded.env.allowLocalModels = true
        loaded.env.localModelPath = "/"
        return loaded
    }

    return {
        runtime: "kokoro",

        /** A repository whose config says it is Kokoro's architecture. */
        claims(path: string): boolean {
            try {
                if (!statSync(path).isDirectory()) return false
                const config = JSON.parse(readFileSync(join(path, "config.json"), "utf-8")) as { model_type?: unknown }
                return config.model_type === "style_text_to_speech_2"
            } catch {
                // Unreadable or no config: not a Kokoro repository, so not claimed —
                // never a load failure attributed to this runtime.
                return false
            }
        },

        async load(path: string): Promise<LoadedWeight> {
            const kokoro = await library()
            const dtype = artifacts.dtype(readdirSync(join(path, "onnx")))
            // On the GPU when this machine offers one — over WebGPU, which reaches
            // the card through Vulkan with no CUDA install: ~5× the CPU's speed,
            // 140–230 ms a sentence. When it cannot open a GPU the voice loads on
            // the CPU and SAYS so, in `deviceNote`, as vision does.
            let device: "gpu" | "cpu" = "gpu"
            let note = "speaks on the GPU, over WebGPU"
            let tts: Awaited<ReturnType<KokoroModule["KokoroTTS"]["from_pretrained"]>>
            try {
                tts = await kokoro.KokoroTTS.from_pretrained(path, { dtype: dtype, device: "webgpu" })
                for (const text of WARM) await tts.generate(text, { voice: VOICE })
            } catch (cause) {
                device = "cpu"
                note = `no GPU: ${cause instanceof Error ? cause.message : String(cause)}`
                try {
                    tts = await kokoro.KokoroTTS.from_pretrained(path, { dtype: dtype, device: "cpu" })
                } catch (failure) {
                    throw err("MODEL_LOAD_FAILED", { detail: `${path} — ${failure instanceof Error ? failure.message : String(failure)} (${note})`, context: { runtime: "kokoro", path: path }, cause: failure })
                }
            }

            /** Text in, a `SoundData` out, at the model's own rate. */
            async function speak(input: unknown): Promise<unknown> {
                const given = input as { text?: unknown; voice?: unknown; speed?: unknown } | null
                if (typeof given?.text !== "string" || given.text.trim() === "") throw err("MODEL_INPUT_INVALID", { detail: "speech synthesis takes { text, voice?, speed? } with something to say" })
                const voice = given.voice ?? VOICE
                if (typeof voice !== "string" || !(voice in tts.voices)) {
                    throw err("MODEL_INPUT_INVALID", { detail: `no voice "${String(voice)}" — it speaks in ${Object.keys(tts.voices).join(", ")}` })
                }
                const speed = given.speed ?? 1
                if (typeof speed !== "number" || !(speed > 0)) throw err("MODEL_INPUT_INVALID", { detail: "`speed` is a number over nothing: 1 is its own" })
                try {
                    const spoken = await tts.generate(given.text, { voice: voice, speed: speed })
                    return sound.encode(spoken.audio, spoken.sampling_rate)
                } catch (cause) {
                    throw err("MODEL_RUN_FAILED", { detail: `${path} — ${cause instanceof Error ? cause.message : String(cause)}`, context: { runtime: "kokoro", path: path }, cause: cause })
                }
            }

            return {
                bytes: readdirSync(join(path, "onnx")).reduce((sum, file) => sum + statSync(join(path, "onnx", file)).size, 0),
                engine: "transform",
                device: device,
                deviceNote: note,
                transform: speak,
                run: speak,
                async unload(): Promise<void> {},
            }
        },
    }
}
