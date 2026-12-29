import { expect, it } from "bun:test"
import { silero } from "../../src/models/graphs/silero"

/** Stands in for onnxruntime: a tensor is its data, and the graph echoes what it was shown. */
class Tensor { constructor(readonly type: string, readonly data: Float32Array, readonly dims: number[]) {} }
/** Answers each frame with the first sample of the context it was shown, and counts its runs in the state. */
const session = {
    inputNames: ["input", "state", "sr"],
    outputNames: ["output", "stateN"],
    async run(feeds: Record<string, Tensor>) {
        const state = Float32Array.from(feeds.state!.data, value => value + 1)
        return { output: { data: Float32Array.of(feeds.input!.data[0]!) }, stateN: { data: state } }
    },
}
const detect = silero.transform({ Tensor: Tensor as never }, session)
const sound = (samples: Float32Array) => ({ kind: "sound", rate: 16000, data: Buffer.from(samples.buffer).toString("base64") })
const ramp = (n: number, from = 0) => Float32Array.from({ length: n }, (_, i) => from + i)

it("is recognised by its inputs and outputs", () => {
    expect(silero.matches(session)).toBe(true)
    expect(silero.matches({ ...session, inputNames: ["input_values"] })).toBe(false)
})

it("shows each frame the last 64 samples of the one before, across calls through its memory", async () => {
    const whole = await detect({ sound: sound(ramp(1024)) }) as { p: number[]; memory: string }
    // The first frame sees silence before it; the second sees samples 448..511 of the first.
    expect(whole.p).toEqual([0, 448])
    const first = await detect({ sound: sound(ramp(512)) }) as { p: number[]; memory: string }
    const second = await detect({ sound: sound(ramp(512, 512)), memory: first.memory }) as { p: number[]; memory: string }
    expect([...first.p, ...second.p]).toEqual(whole.p)
    expect(second.memory).toBe(whole.memory)
    // The state ran twice.
    expect(new Float32Array(Buffer.from(whole.memory, "base64").buffer.slice(0))[0]).toBe(2)
})

it("holds samples short of a frame until the next call completes one", async () => {
    const first = await detect({ sound: sound(ramp(700)) }) as { p: number[]; memory: string }
    expect(first.p).toEqual([0])
    const second = await detect({ sound: sound(ramp(324, 700)), memory: first.memory }) as { p: number[]; frameMs: number }
    expect(second.p).toEqual([448])
    expect(second.frameMs).toBe(32)
})

it("refuses what it cannot judge rather than guessing", async () => {
    await expect(detect({ sound: { kind: "sound", rate: 16000, data: 5 } })).rejects.toThrow(/expects a SoundData/)
    await expect(detect({ sound: sound(ramp(512)), memory: "AAAA" })).rejects.toThrow(/not one this model gave/)
})
