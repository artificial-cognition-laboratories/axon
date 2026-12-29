import { describe, expect, it } from "bun:test"
import { open } from "../src/playback"

const FORMAT = { rate: 24000, bits: 16, channels: 1, signed: true, littleEndian: true } as const

describe("playback", () => {
    it("plays chunks written one after another as one sound, and finishes when ended", async () => {
        const playback = open(FORMAT, "null")
        playback.write(new Uint8Array(4800))
        playback.write(new Uint8Array(4800))
        playback.end()
        const result = await playback.done
        expect(result).toEqual({ ok: true, exitCode: 0, said: "" })
    })

    it("says why the player failed", async () => {
        const playback = open(FORMAT, "no-such-device")
        playback.write(new Uint8Array(4800))
        playback.end()
        const result = await playback.done
        expect(result.ok).toBe(false)
        expect(result.said).toContain("no-such-device")
    })
})
