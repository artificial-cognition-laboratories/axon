import { describe, expect, test } from "bun:test"
import type { AxonTransformDriver, ResolvedEngineFacts } from "@arcforge/types"
import { STANDARD } from "../../../src/runtime/services"

/**
 * The speech adapters, against a transform that records what crossed to it:
 * what the engine socket sees is the contract between the interface and the
 * daemon's runtimes, and both sides are tested against it — this side here,
 * the daemon's against real weights by `axon conform`.
 */
function driver(answer: (input: unknown) => unknown) {
    const seen: unknown[] = []
    const transform: AxonTransformDriver = { kind: "transform", async transform(input) { seen.push(input); return answer(input) } }
    return { seen: seen, transform: transform }
}

const FACTS: ResolvedEngineFacts = { type: "transform", modalities: { in: [], out: [] }, slots: 1 }

describe("speech-to-text@1", () => {
    test("sends the sound as SoundData at its own rate, and answers the trimmed text", async () => {
        const { seen, transform } = driver(() => ({ text: " Hello world. " }))
        const hear = STANDARD["speech-to-text@1"]!.provider(transform, "hear", FACTS)
        const samples = new Float32Array([0, 0.5, -0.25])
        expect(await hear.call("transcribe", { sound: { rate: 24000, samples: samples } })).toEqual({ text: "Hello world." })
        const sent = seen[0] as { kind: string; rate: number; data: string }
        expect(sent.kind).toBe("sound")
        expect(sent.rate).toBe(24000)
        expect([...new Float32Array(Buffer.from(sent.data, "base64").buffer.slice(0))]).toEqual([0, 0.5, -0.25])
    })

    test("refuses an answer with no text", async () => {
        const { transform } = driver(() => ({ chunks: [] }))
        const hear = STANDARD["speech-to-text@1"]!.provider(transform, "hear", FACTS)
        await expect(hear.call("transcribe", { sound: { rate: 16000, samples: new Float32Array(4) } })).rejects.toThrow("without text")
    })
})

describe("text-to-speech@1", () => {
    test("passes text and voice through, and answers a Sound at the provider's rate", async () => {
        const back = new Float32Array([0.1, -0.1])
        const { seen, transform } = driver(() => ({ kind: "sound", rate: 24000, data: Buffer.from(back.buffer).toString("base64") }))
        const speak = STANDARD["text-to-speech@1"]!.provider(transform, "speak", FACTS)
        const sound = await speak.call("speak", { utterance: { text: "Hi.", voice: "af_heart" } }) as { rate: number; samples: Float32Array }
        expect(seen[0]).toEqual({ text: "Hi.", voice: "af_heart" })
        expect(sound.rate).toBe(24000)
        expect([...sound.samples]).toEqual([...back])
    })

    test("refuses nothing to say before it reaches the engine", async () => {
        const { seen, transform } = driver(() => null)
        const speak = STANDARD["text-to-speech@1"]!.provider(transform, "speak", FACTS)
        await expect(speak.call("speak", { utterance: { text: "  " } })).rejects.toThrow("something to say")
        expect(seen).toEqual([])
    })
})
