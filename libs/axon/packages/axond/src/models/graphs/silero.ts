import { err } from "@arcforge/err"
import { sound } from "../sound"
import type { Graph } from "./types"

/** The rate Silero hears at, the samples it judges at once, and the samples of the frame before it sees too. */
const RATE = 16000
const FRAME = 512
const CONTEXT = 64
/** The LSTM's state: two layers of 128. */
const STATE = 2 * 128

/**
 * Silero VAD — whether a voice is speaking, for each 32 ms frame of sound.
 *
 * Its LSTM is what tells a pause mid-sentence from the end of speech, so each
 * frame must be judged with the state the frame before it left. The daemon
 * keeps none: the state, the last 64 samples (which v5 is shown beside every
 * frame) and any samples short of a whole frame cross back as `memory`, and
 * the caller hands it over with the next sound of the same stream. A stream
 * is then exactly the caller's to hold, start (no memory) and drop — and the
 * caller sends whatever it has, at its own rate.
 *
 * In: `{ sound: SoundData, memory?: string | null }`. Out: `{ p, frameMs,
 * memory }`, one probability for each whole frame the sound completed.
 */
export const silero: Graph = {
    name: "silero-vad",
    matches: session => same(session.inputNames, ["input", "state", "sr"]) && same(session.outputNames, ["output", "stateN"]),
    transform(onnx, session) {
        const sr = new onnx.Tensor("int64", BigInt64Array.from([BigInt(RATE)]), [])
        return async (given: unknown) => {
            const { samples, held } = read(given)
            const state = held.state.slice()
            const window = new Float32Array(CONTEXT + FRAME)
            window.set(held.context, 0)
            const pending = join(held.rest, samples)
            const whole = pending.length - pending.length % FRAME
            const p: number[] = []
            for (let at = 0; at < whole; at += FRAME) {
                window.set(pending.subarray(at, at + FRAME), CONTEXT)
                const out = await session.run({
                    input: new onnx.Tensor("float32", window.slice(), [1, CONTEXT + FRAME]),
                    state: new onnx.Tensor("float32", state.slice(), [2, 1, 128]),
                    sr: sr,
                }) as { output: { data: Float32Array }; stateN: { data: Float32Array } }
                p.push(out.output.data[0]!)
                state.set(out.stateN.data)
                window.copyWithin(0, FRAME, FRAME + CONTEXT)
            }
            return { p: p, frameMs: FRAME / RATE * 1000, memory: memory.write(state, window.subarray(0, CONTEXT), pending.subarray(whole)) }
        }
    },
}

/** What a stream carries between calls, as one float block: the state, the context, then the samples short of a frame. */
const memory = {
    write(state: Float32Array, context: Float32Array, rest: Float32Array): string {
        const kept = new Float32Array(STATE + CONTEXT + rest.length)
        kept.set(state, 0)
        kept.set(context, STATE)
        kept.set(rest, STATE + CONTEXT)
        return Buffer.from(kept.buffer).toString("base64")
    },
    read(value: unknown): { state: Float32Array; context: Float32Array; rest: Float32Array } {
        if (value === undefined || value === null) return { state: new Float32Array(STATE), context: new Float32Array(CONTEXT), rest: new Float32Array(0) }
        if (typeof value !== "string") throw err("MODEL_INPUT_INVALID", { detail: "memory is the string the last answer gave" })
        const raw = Buffer.from(value, "base64")
        const floats = raw.byteLength / 4
        if (raw.byteLength % 4 !== 0 || floats < STATE + CONTEXT || floats >= STATE + CONTEXT + FRAME) {
            throw err("MODEL_INPUT_INVALID", { detail: "memory is not one this model gave — start the stream again without it" })
        }
        const all = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength))
        return { state: all.subarray(0, STATE), context: all.subarray(STATE, STATE + CONTEXT), rest: all.subarray(STATE + CONTEXT) }
    },
}

/** The call, checked at the seam: its sound at Silero's rate, and what the stream held. */
function read(given: unknown): { samples: Float32Array; held: ReturnType<typeof memory.read> } {
    const call = (given ?? {}) as { sound?: unknown; memory?: unknown }
    const heard = sound.decode(call.sound, "voice activity")
    return { samples: sound.resample(heard, RATE), held: memory.read(call.memory) }
}

function join(a: Float32Array, b: Float32Array): Float32Array {
    if (a.length === 0) return b
    const joined = new Float32Array(a.length + b.length)
    joined.set(a)
    joined.set(b, a.length)
    return joined
}

function same(names: readonly string[] | undefined, expected: string[]): boolean {
    return names !== undefined && names.length === expected.length && expected.every(name => names.includes(name))
}
