/**
 * Conversing — a model whose side of the conversation is held elsewhere.
 *
 * A generate driver is a token pipe: whoever calls it sends the whole context
 * every time and owns the loop. Some of the best models are not reachable
 * that way. They come as a whole agent, which keeps its own history, calls
 * its own tools and decides when it is finished. A converse driver is one of
 * those: it is sent only what is new, and is asked what has happened since.
 *
 * It runs on the SUPERVISOR'S side of the link, like every engine. What it
 * does there is done on this machine and outside the agent's box, so nothing
 * it does goes unasked: every step is put to `ConverseHost.allow` first.
 */

import type { AxonEngineFault, EngineEffort } from "./engine"

/** What a conversation is opened with. */
export type ConverseBrief = {
    /** Who the model is here and what it should know, on top of what it already is. */
    instructions: string
    /** Go on with an earlier conversation, by its id. Gone, it begins an empty one, and says so (`resumed`). */
    resume?: string
    /** With `resume`: go on from just before this message of it, by the mark `said` gave — leaving the earlier conversation as it was. */
    before?: string
    /** Whether it may run code in the agent. It asks with a `run` happening and waits for the answer. */
    runs?: boolean
    /** What was said before, kept by the machine whichever model it was said to. */
    past: ConversePast
}

/**
 * One line of a conversation as the machine keeps it: the same for every
 * model, so that any of them can go on with what another began.
 */
export type ConverseEntry =
    | { kind: "said"; text: string; pictures?: readonly ConversePicture[] }
    | { kind: "text"; text: string }
    | { kind: "run"; step: string; text: string }
    | { kind: "answer"; step: string; ok: boolean; text: string }
    /** A tool of the model's own, used by whichever model answered then. */
    | { kind: "step"; step: string; tool: string; data?: string }
    | { kind: "result"; step: string; ok: boolean; text: string }
    | { kind: "ended"; why: "done" | "interrupted" | "failed" }
    /** All that came before the last `kept` entries, in short. */
    | { kind: "summary"; text: string; kept: number }

export type ConversePast = {
    /** The conversation as it stands now: read again at each use, for it grows. What was summed up is there as its summary. */
    entries(): readonly ConverseEntry[]
    /** What this model's own store has not seen: said to another model since. Empty for a conversation only it has had. */
    missed: readonly ConverseEntry[]
}

/** A picture, as the file it came as, in base64: what is said crosses to the model's side as JSON. */
export type ConversePicture = { mime: string; data: string }

/** Something said to it. */
export type ConverseSaid = {
    /** May be empty when there are pictures. */
    text: string
    /** What it is shown with the words, in the order they name them. Only for a driver that `sees`. */
    pictures?: readonly ConversePicture[]
    /** The sayer's own name for it, given back when it is taken in: how it knows which turn answered it. */
    ref?: string
}

/** What came of code it asked to run. */
export type ConverseAnswer = {
    /** The `run` this answers, by its `step`. */
    step: string
    ok: boolean
    text: string
}

/**
 * One thing that happened in a conversation, in the order it did.
 *
 * - `said`     a message of ours was taken in; `mark` names it, for `before`
 * - `text`     more of its reply
 * - `thinking` more of its reasoning, where the model shows it
 * - `step`     it is using a tool of its own: `step`, `tool`, and what it is doing as `activity` and `data`
 * - `result`   what came of a `step`: `ok`, `text`
 * - `run`      it asks to run `text` in the agent, and waits for the answer to `step`
 * - `usage`    what the turn has cost so far
 * - `summary`  the conversation was growing too long, and all but its last `kept` entries are now `text`. For
 *              the machine's record; a mind is not told
 * - `ended`    its turn is over: `why`, and `text` when it failed
 * - `began`    it started a turn by itself, nothing having been said to it: `text` is what about. Its `ended` follows
 * - `background` how many commands and helpers it has `running` beside the conversation, which outlive its
 *              turn — told whenever that changes
 */
export type ConverseHappened = {
    kind: "said" | "text" | "thinking" | "step" | "result" | "run" | "usage" | "summary" | "ended" | "began" | "background" | "compacting" | "compacted"
    text?: string
    mark?: string
    /** With `said`: the sayer's name for the message. */
    ref?: string
    step?: string
    /** The step this one was made inside, when a helper of the model's own made it. */
    within?: string
    tool?: string
    /**
     * What the step does, in the words every agent's work is recorded in:
     * `file:patch`, `proc:exec`. Its details are `data`, as JSON. Absent for
     * a step that is only the model's own bookkeeping.
     */
    activity?: string
    data?: string
    ok?: boolean
    usage?: ConverseUsage
    /** With `background`: how many are still going. */
    running?: number
    /** With `background`: what each of them is, where the model says. */
    tasks?: ConverseTask[]
    /** With `summary`: how many of the newest entries it leaves as they are. */
    kept?: number
    /** With `compacted`: the tokens the conversation held before it was summed up, and after, where the model says. */
    before?: number
    after?: number
    /** "done": it finished. "interrupted": it was stopped. "failed": it could not go on. */
    why?: "done" | "interrupted" | "failed"
    /** With "failed": what the provider said was wrong, where it said so in terms a machine reads. For the record; a mind is not told. */
    fault?: AxonEngineFault
}

/** Something a model has going beside the conversation: a command it put in the background, or a helper of its own. */
export type ConverseTask = {
    id: string
    kind: "command" | "helper"
    /** What it is, in the model's words. */
    about: string
}

export type ConverseUsage = {
    /** Tokens read, those already cached included. */
    input: number
    output: number
    /** Tokens its context now holds. */
    held: number
    /** How many it can hold — absent when nobody says. */
    window?: number
}

/** Which model answers a conversation: its source, and its name there. */
export type ConverseServing = { provider: string; model: string }

/** A step a model means to take, before it takes it. */
export type ConverseStep = {
    id: string
    tool: string
    input: Readonly<Record<string, unknown>>
}

/** Whether a step may be taken — and, when not, why, in words the model reads. */
export type ConverseVerdict = { allow: true } | { allow: false; reason: string }

/** What the machine decides for a conversation, whichever model holds it. */
export type ConverseHost = {
    /** Where it works. */
    cwd: string
    /**
     * Whether it may use tools of its own at all. False for a confined agent:
     * its box cannot hold a model that works outside it, so what the model
     * does, it does by running code in the agent.
     */
    tools: boolean
    /** How hard to think, as the person or the mind chose — null leaves it to the model. */
    effort(): EngineEffort | null
    /** Asked before EVERY step. A driver that cannot ask before a step must not take it. */
    allow(step: ConverseStep, signal: AbortSignal): Promise<ConverseVerdict>
}

/** One open conversation, as a driver holds it. */
export type ConverseConversation = {
    /** Names it for good: what `resume` takes, after this process has gone too. */
    readonly id: string
    /** Whether it goes on with what the brief's `resume` named. */
    readonly resumed: boolean
    /** Say something — to begin a turn, or in the middle of one. */
    say(said: ConverseSaid): Promise<void>
    answer(answer: ConverseAnswer): Promise<void>
    /** Stop the turn it is in. Its `ended` follows. Nothing, when it is in none. */
    interrupt(): Promise<void>
    /** Let what its turn is waiting on go on beside it, so that the turn does too. False when there is nothing that can. */
    background(): Promise<boolean>
    close(): Promise<void>
}

/** Where a conversation tells what happens in it. */
export type ConverseSink = (happened: ConverseHappened) => void

export type AxonConverseDriver = {
    readonly kind: "converse"
    /** Whether something said mid-turn reaches the turn it is in, rather than waiting for the next. */
    readonly steers: boolean
    /** Whether it can be shown pictures. */
    readonly sees: boolean
    /**
     * Whose store its conversations are kept in — one name for every model
     * that can go on with the same ones. Null: it keeps none, and is given
     * the whole of the past each time.
     */
    readonly keeps: string | null
    /**
     * Open a conversation. `said` is told within `say`, before it returns
     * control: it is how the machine knows which message a mark names. What goes wrong once it is open is told through `tell`, as an `ended` that failed. */
    open(brief: ConverseBrief, host: ConverseHost, tell: ConverseSink): Promise<ConverseConversation>
}

/** Conversations held on the supervisor's side, as the agent's side reaches them: by id, by plain calls. */
export type ConverseCalls = {
    call(method: string, args: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<unknown>
    /** A person stopped the agent: every turn in progress stops. */
    interrupt(): Promise<void>
    /** Close every one of them — only where they are held. */
    close?(): Promise<void>
}
