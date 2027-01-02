import { err } from "@arcforge/err"
import type { AxonEngineMessage, DepthMap, Masks, SoundData } from "@arcforge/types"
import type { LoadedWeight } from "../adapter"
import { media } from "./media"
import type { TrialAnswer, TrialAnswering, TrialRequest } from "./types"

type Ask = (weight: LoadedWeight, request: TrialRequest, signal: AbortSignal) => Promise<TrialAnswer>

/** As much of a tensor as is worth reading. The rest is counted. */
const SHOWN = 64
/** Sent to a detector in place of its own, which hides whatever it is unsure of: what to hide is the page's to say. */
const FAINTEST = .05

/** How a model is asked what it is for, by Hugging Face's name for that. */
const ASKS: Readonly<Record<string, Ask>> = {
    "automatic-speech-recognition": async (weight, { input }) => ({ kind: "text", text: written(await weight.run(await media.sound(input))) }),
    "text-to-speech": async (weight, { input, settings }) => {
        const made = await weight.run({ text: input.words, ...(settings.speed !== undefined && settings.speed !== 1 ? { speed: settings.speed } : {}) }) as SoundData
        return { kind: "audio", ...media.wav(made) }
    },
    "depth-estimation": async (weight, { input }) => ({ kind: "depth", depth: (await weight.run(await media.picture(input)) as DepthMap).depth }),
    "mask-generation": async (weight, { input }) => {
        const image = await media.picture(input)
        const { masks } = await weight.run({ kind: "segment", image: image, points: input.points.map(({ x, y }) => ({ x: x * image.width, y: y * image.height })) }) as Masks
        return { kind: "masks", masks: masks.map(({ mask, score }, index) => ({ label: `Point ${index + 1}`, score: score, mask: mask })) }
    },
    "object-detection": boxes,
    "zero-shot-object-detection": boxes,
    "image-classification": async (weight, { input }) => {
        const found = await weight.run(await media.picture(input)) as { label: string; score: number }[]
        return { kind: "shares", shares: found.map(({ label, score }) => ({ name: label, share: score })) }
    },
    "image-feature-extraction": async (weight, { input }) => ({ kind: "json", value: brief(await weight.run(await media.tiled(input))) }),
    "feature-extraction": words,
    "sentence-similarity": words,
}

/**
 * Put a message to a loaded model, in the way that model is called, and give
 * back what it says in the one shape a page draws.
 */
export async function* ask(weight: LoadedWeight, request: TrialRequest, signal: AbortSignal): TrialAnswering {
    if (weight.answer) return yield* weight.answer(request, signal)
    if (request.input.raw !== null) return yield { type: "answer", answer: { kind: "json", value: brief(await weight.run(parsed(request.input.raw))) } }
    if (request.input.question) throw err("MODEL_INPUT_INVALID", { detail: "this copy of it only writes, and cannot say how likely each answer is — try the original, which runs in Python" })
    if (weight.chat) return yield* talk(weight.chat, request, signal)
    const how = request.task === null ? undefined : ASKS[request.task]
    if (!how) throw err("MODEL_INPUT_INVALID", { detail: `how to ask a ${request.task ?? "model that does not say what it is for"} is not known here — write what it takes as JSON` })
    yield { type: "answer", answer: await how(weight, request, signal) }
}

async function* talk(chat: NonNullable<LoadedWeight["chat"]>, { input, before, settings }: TrialRequest, signal: AbortSignal): TrialAnswering {
    if (input.media.length || before.some(({ said }) => said.media.length)) throw err("MODEL_INPUT_INVALID", { detail: "what runs here of this model reads words only: it cannot see or hear what is attached" })
    const messages: AxonEngineMessage[] = [
        ...(settings.system?.trim() ? [{ role: "system" as const, content: settings.system }] : []),
        ...before.flatMap(({ said, answered }) => [{ role: "user" as const, content: said.words }, { role: "assistant" as const, content: answered }]),
        { role: "user" as const, content: input.words },
    ]
    const events = chat({
        messages: messages, signal: signal,
        ...(settings.length !== undefined ? { maxTokens: settings.length } : {}),
        ...(settings.temperature !== undefined ? { temperature: settings.temperature } : {}),
        ...(settings.topP !== undefined ? { topP: settings.topP } : {}),
    })
    for await (const event of events) {
        if (event.type === "text:delta") yield { type: "more", text: event.content }
        else if (event.type === "done") yield { type: "answer", answer: { kind: "text", text: event.response.text } }
    }
}

async function boxes(weight: LoadedWeight, { input }: TrialRequest): Promise<TrialAnswer> {
    const image = await media.picture(input)
    const found = await weight.run({ images: image, threshold: FAINTEST, ...(input.labels.length ? { labels: input.labels } : {}) }) as { label: string; score: number; box: { xmin: number; ymin: number; xmax: number; ymax: number } }[]
    return { kind: "boxes", boxes: found.map(({ label, score, box }) => ({
        label: label, score: score, x: box.xmin / image.width, y: box.ymin / image.height, width: (box.xmax - box.xmin) / image.width, height: (box.ymax - box.ymin) / image.height,
    })) }
}

async function words(weight: LoadedWeight, { input }: TrialRequest): Promise<TrialAnswer> {
    return { kind: "json", value: brief(await weight.run(input.words)) }
}

function written(out: unknown): string {
    if (typeof out === "object" && out !== null && "text" in out && typeof out.text === "string") return out.text.trim()
    throw err("MODEL_RUN_FAILED", { detail: "the recogniser answered with something other than words" })
}

function parsed(raw: string): unknown {
    try { return JSON.parse(raw) } catch (cause) { throw err("MODEL_INPUT_INVALID", { detail: "what was written is not JSON", cause: cause }) }
}

/** The same value, with its long runs of numbers cut to their start. */
function brief(value: unknown): unknown {
    if (ArrayBuffer.isView(value) && !(value instanceof DataView)) return brief(Array.from(value as Float32Array))
    if (Array.isArray(value)) {
        const all: unknown[] = value
        return all.length > SHOWN && all.every(entry => typeof entry === "number") ? [...all.slice(0, SHOWN), `and ${all.length - SHOWN} more`] : all.map(brief)
    }
    if (typeof value === "bigint") return Number(value)
    if (typeof value !== "object" || value === null) return value
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, brief(entry)]))
}
