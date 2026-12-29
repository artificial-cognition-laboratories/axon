import { err } from "@arcforge/err"
import type { SoundData } from "@arcforge/types"

/** Samples and the rate they were taken at. */
export type Samples = { rate: number; samples: Float32Array }

/**
 * Sound — `SoundData` across the socket, and the rate a model hears at.
 *
 * A speech model hears at one rate (Whisper at 16 kHz) and a caller records
 * at whatever its microphone gives. Converting here, where the model's rate
 * is known, means no caller ever has to know it.
 */
export const sound = {
    /** A `SoundData`'s samples, after checking it is one. */
    decode(input: unknown, task: string): Samples {
        const given = input as Partial<SoundData> | null
        if (given?.kind !== "sound" || typeof given.rate !== "number" || !(given.rate > 0) || typeof given.data !== "string") {
            throw err("MODEL_INPUT_INVALID", { detail: `${task} expects a SoundData { kind: "sound", rate, data: base64 float32 }`, context: { task: task } })
        }
        const bytes = Buffer.from(given.data, "base64")
        if (bytes.length % 4 !== 0) throw err("MODEL_INPUT_INVALID", { detail: `SoundData holds ${bytes.length} bytes, not a whole number of float32 samples`, context: { task: task } })
        const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
        return { rate: given.rate, samples: samples }
    },

    encode(samples: Float32Array, rate: number): SoundData {
        return { kind: "sound", rate: rate, data: Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString("base64") }
    },

    /**
     * The same sound at another rate. Going down, each output sample first
     * averages the input it covers — a box low-pass, so what the lower rate
     * cannot hold folds away rather than aliasing back in as noise; then
     * linear interpolation between neighbours. Good enough for speech, which
     * is all this serves.
     */
    resample(from: Samples, rate: number): Float32Array {
        if (from.rate === rate) return from.samples
        const ratio = from.rate / rate
        const source = ratio > 1 ? smooth(from.samples, Math.ceil(ratio)) : from.samples
        const length = Math.floor(from.samples.length / ratio)
        const out = new Float32Array(length)
        for (let i = 0; i < length; i++) {
            const at = i * ratio
            const left = Math.floor(at)
            const right = Math.min(left + 1, source.length - 1)
            const t = at - left
            out[i] = source[left]! * (1 - t) + source[right]! * t
        }
        return out
    },
}

/** A centred running mean `width` samples wide. */
function smooth(samples: Float32Array, width: number): Float32Array {
    const out = new Float32Array(samples.length)
    const half = Math.floor(width / 2)
    let sum = 0
    let count = 0
    for (let i = -half; i < samples.length; i++) {
        const entering = i + half
        if (entering < samples.length) { sum += samples[entering]!; count++ }
        const leaving = i - half - 1
        if (leaving >= 0) { sum -= samples[leaving]!; count-- }
        if (i >= 0) out[i] = sum / count
    }
    return out
}
