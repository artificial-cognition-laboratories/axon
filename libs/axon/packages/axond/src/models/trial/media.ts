import { err } from "@arcforge/err"
import type { ImageInput, SoundData } from "@arcforge/types"
import { sound } from "../sound"
import type { TrialInput, TrialMedium } from "./types"

/** The most a picture measures when it reaches a model here, px: past every size they work at, and a phone's picture is twelve times as much. */
const SIDE = 1600
/** Sides that divide evenly by the patches of every encoder here, which are 14 or 16 px. */
const TILE = 112
/** What sound is read at, Hz. Every recogniser here hears at this rate, and one that did not would be converted for. */
const RATE = 16_000

/** Media — what was given with a message, as the runtimes here take it, and what they make as something to show. */
export const media = {
    /** The picture in a message, as pixels: upright, and no larger than a model can use. */
    picture: (input: TrialInput): Promise<ImageInput> => pixels(input),
    /** The same, at the nearest size that an encoder which reads a picture in patches can cut up. */
    tiled: (input: TrialInput): Promise<ImageInput> => pixels(input, TILE),


    /** The sound in a message, as samples. */
    async sound(input: TrialInput): Promise<SoundData> {
        const given = find(input, "audio")
        let child: Bun.Subprocess<"pipe", "pipe", "pipe">
        try {
            child = Bun.spawn(["ffmpeg", "-v", "error", "-i", "pipe:0", "-f", "f32le", "-ac", "1", "-ar", String(RATE), "pipe:1"], { windowsHide: true, stdin: "pipe", stdout: "pipe", stderr: "pipe" })
        } catch (cause) {
            throw err("MODEL_INPUT_INVALID", { detail: "reading a recording needs ffmpeg, which is not on this machine", cause: cause })
        }
        child.stdin.write(bytes(given))
        // It stops reading once it has what it needs, or cannot read it at all. What it says decides which.
        const sent = Promise.resolve(child.stdin.end()).catch(() => 0)
        const [raw, said, code] = await Promise.all([new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(), child.exited, sent])
        if (code !== 0) throw err("MODEL_INPUT_INVALID", { detail: `the recording could not be read: ${said.trim().split("\n").at(-1) ?? `ffmpeg stopped with ${code}`}` })
        if (raw.byteLength === 0) throw err("MODEL_INPUT_INVALID", { detail: "the recording has no sound in it" })
        return { kind: "sound", rate: RATE, data: Buffer.from(raw).toString("base64") }
    },

    /** Samples as a file a page can play. */
    wav(made: SoundData): { uri: string; durationMs: number } {
        const { samples, rate } = sound.decode(made, "playing")
        const file = Buffer.alloc(44 + samples.length * 2)
        file.write("RIFF", 0); file.writeUInt32LE(36 + samples.length * 2, 4); file.write("WAVEfmt ", 8)
        file.writeUInt32LE(16, 16); file.writeUInt16LE(1, 20); file.writeUInt16LE(1, 22)
        file.writeUInt32LE(rate, 24); file.writeUInt32LE(rate * 2, 28); file.writeUInt16LE(2, 32); file.writeUInt16LE(16, 34)
        file.write("data", 36); file.writeUInt32LE(samples.length * 2, 40)
        samples.forEach((sample, index) => file.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * 32_767), 44 + index * 2))
        return { uri: `data:audio/wav;base64,${file.toString("base64")}`, durationMs: Math.round(samples.length / rate * 1000) }
    },
}

function find(input: TrialInput, medium: "image" | "audio"): TrialMedium {
    const found = input.media.find(({ mime }) => mime.startsWith(`${medium}/`))
    if (!found) throw err("MODEL_INPUT_INVALID", { detail: medium === "image" ? "it needs a picture" : "it needs a recording" })
    return found
}

function bytes({ uri }: TrialMedium): Buffer {
    const comma = uri.indexOf(",")
    if (!uri.startsWith("data:") || comma < 0) throw err("MODEL_INPUT_INVALID", { detail: "what was given with a message comes whole, as a data: address" })
    return uri.slice(0, comma).endsWith(";base64") ? Buffer.from(uri.slice(comma + 1), "base64") : Buffer.from(decodeURIComponent(uri.slice(comma + 1)))
}

async function pixels(input: TrialInput, tile = 1): Promise<ImageInput> {
    const { default: sharp } = await import("sharp")
    const given = find(input, "image")
    try {
        const upright = sharp(bytes(given)).rotate().resize({ width: SIDE, height: SIDE, fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).toColourspace("srgb")
        const { data, info } = await upright.raw().toBuffer({ resolveWithObject: true })
        const [width, height] = [info.width, info.height].map(side => Math.max(1, Math.round(side / tile)) * tile) as [number, number]
        const fitted = tile === 1 ? data : await sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } }).resize({ width: width, height: height, fit: "fill" }).raw().toBuffer()
        return { kind: "image", width: width, height: height, channels: 3, data: fitted.toString("base64") }
    } catch (cause) {
        throw err("MODEL_INPUT_INVALID", { detail: `the picture could not be read: ${cause instanceof Error ? cause.message : String(cause)}`, cause: cause })
    }
}
