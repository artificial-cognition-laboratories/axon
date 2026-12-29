import { describe, expect, test } from "bun:test"
import { sound } from "../../src/models/sound"

describe("sound across the engine socket", () => {
    test("round-trips samples and rate", () => {
        const samples = new Float32Array([0, 0.25, -1, 1])
        const decoded = sound.decode(sound.encode(samples, 24000), "automatic-speech-recognition")
        expect(decoded.rate).toBe(24000)
        expect([...decoded.samples]).toEqual([...samples])
    })

    test("refuses what is not sound, naming the task", () => {
        expect(() => sound.decode({ kind: "image" }, "automatic-speech-recognition")).toThrow("automatic-speech-recognition")
    })

    test("resamples to the rate asked, keeping the duration and the tone", () => {
        const rate = 24000
        const tone = Float32Array.from({ length: rate }, (_, at) => Math.sin(2 * Math.PI * 440 * at / rate))
        const down = sound.resample({ rate: rate, samples: tone }, 16000)
        expect(down.length).toBe(16000)
        // A 440 Hz tone survives the low-pass meant for what 16k cannot hold.
        const peak = down.slice(100, -100).reduce((most, value) => Math.max(most, Math.abs(value)), 0)
        expect(peak).toBeGreaterThan(0.9)
    })

    test("leaves sound already at the rate as it is", () => {
        const samples = new Float32Array([0.1, 0.2])
        expect([...sound.resample({ rate: 16000, samples: samples }, 16000)]).toEqual([...samples])
    })
})
