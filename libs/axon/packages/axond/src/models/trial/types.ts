import type { TensorOutput } from "@arcforge/types"
import type { InstallableRuntime } from "../types"

/** One choice of several, a level on a scale whose options are in order, or yes or no. */
export type TrialQuestion = { type: "choice" | "score" | "noul"; instructions: string; options: string[] }

/** A picture, a sound or a video, whole, as a `data:` address. */
export type TrialMedium = { uri: string; mime: string }

/** One message to a model, whatever it takes. What a model has no use for is left empty. */
export type TrialInput = {
    words: string
    media: TrialMedium[]
    /** The names of what to look for, or to choose between. */
    labels: string[]
    /** Places in the first picture, as shares of its width and height. */
    points: { x: number; y: number }[]
    question: TrialQuestion | null
    /** JSON, in place of the rest, for a model whose way of being asked is not known here. */
    raw: string | null
}

/** What can be turned, by the names the page has for them. One a model has no use for is not sent. */
export type TrialSettings = { system?: string; temperature?: number; topP?: number; length?: number; threshold?: number; steps?: number; guidance?: number; speed?: number }

/** Something found in a picture, placed in shares of its width and height. */
export type TrialFound = { label: string; score: number; x: number; y: number; width: number; height: number }
export type TrialShare = { name: string; share: number }

/** What a model answered with, as something that can be drawn. */
export type TrialAnswer =
    | { kind: "text"; text: string }
    | { kind: "image"; uri: string }
    | { kind: "audio"; uri: string; durationMs: number | null }
    | { kind: "video"; uri: string }
    /** Nearer is larger, with no unit. */
    | { kind: "depth"; depth: TensorOutput }
    | { kind: "boxes"; boxes: TrialFound[] }
    | { kind: "masks"; masks: { label: string; score: number; mask: TensorOutput }[] }
    /** How likely it holds each option to be. */
    | { kind: "shares"; shares: TrialShare[] }
    | { kind: "json"; value: unknown }

/** How long it took, ms. `load` is null when it was loaded already; `first`, until the first of a written answer. */
export type TrialTiming = { load: number | null; first: number | null; total: number }

/** What answered: which of its files, with what, and where. */
export type TrialRan = { id: string; runtime: string; device: "gpu" | "cpu" | null; note: string | null }

/** How a model last did here. */
export type TrialResult = {
    /** Epoch ms. */
    at: number
    /** Why it gave no answer. Null when it gave one. */
    problem: string | null
    /** Null when it gave no answer. */
    timing: TrialTiming | null
    ran: TrialRan | null
    /** What its weights took once loaded. */
    bytes: number | null
}

/** What has to be done before it can be asked, which only a person can decide. */
export type TrialNeed =
    /** `file` picks the variant to fetch. Null is the whole repository. */
    | { kind: "download"; file: string | null; label: string; bytes: number | null }
    | { kind: "runtime"; runtime: InstallableRuntime }
    /** It comes with code of its own, which would run with all this person can reach. */
    | { kind: "code"; files: string[] }

export type TrialRequest = {
    /** The repository — `hf:owner/name`. Which of its files is settled here. */
    model: string
    /** What it is for, as Hugging Face names it. */
    task: string | null
    input: TrialInput
    /** What was said before, for a model that holds a conversation. Oldest first. */
    before: { said: TrialInput; answered: string }[]
    settings: TrialSettings
}

export type TrialEvent =
    | { type: "stage"; stage: "loading" | "answering" }
    /** How far along it is, in words: a download of its own, a step of many. */
    | { type: "note"; note: string }
    /** More of an answer in words. */
    | { type: "more"; text: string }
    /** Nothing was asked: this comes first. The last event. */
    | { type: "needs"; need: TrialNeed }
    /** All of it. The last event. */
    | { type: "done"; answer: TrialAnswer; timing: TrialTiming; ran: TrialRan }

/** What answers a message: words as they come, then all of it. */
export type TrialAnswering = AsyncGenerator<{ type: "more"; text: string } | { type: "note"; note: string } | { type: "answer"; answer: TrialAnswer }>
