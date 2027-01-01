/**
 * A conversation with a model that keeps its own side of it.
 *
 * `chat@1` is a model with no memory: a mind sends it the whole conversation
 * and gets the next reply. This is the other kind. The model holds the
 * conversation, works through it with tools of its own, and says when it is
 * finished. A mind sends only what is new, and asks what has happened. It
 * cannot rewrite what was already said — it can say more, stop the model, or
 * begin a new conversation.
 *
 * What the model does with its own tools is allowed or refused by the machine
 * it runs on. A mind hears of each step; it is not asked.
 *
 * A conversation is named by its id, which outlives the process: a mind that
 * keeps it can go on with the same conversation another day.
 */
export interface Converse {
    describe(): {
        /** Whether something said while the model works reaches it there, rather than waiting for its next turn. */
        steers: boolean
    }

    /** Begin a conversation, or go on with one. */
    open(brief: Brief): Promise<Opened>

    /** Say something. Begins a turn, or joins the one in progress. */
    say(id: string, said: Said): Promise<void>

    /**
     * What has happened since `heard` — waiting until something has. `heard`
     * is the last answer's own, 0 at first; what came after it is kept until
     * it is asked past, so an answer that was lost on its way is given again.
     * In order, with nothing left out. One asker at a time.
     */
    next(id: string, heard: u32): Promise<Heard>

    /** Answer code it asked to run. */
    answer(id: string, answer: Answer): Promise<void>

    /** Stop the turn it is in; its `ended` follows. Nothing, when it is in none. */
    interrupt(id: string): Promise<void>
}

export interface Brief {
    /** Who the model is here and what it should know, on top of what it already is. */
    instructions: string
    /** An earlier conversation to go on with, by its id. */
    resume?: string
    /** With `resume`: go on from just before this message, by its `mark` — the earlier conversation is left as it was. */
    before?: string
    /** Whether it may ask for code to be run in the agent. */
    runs?: boolean
}

export interface Opened {
    id: string
    /** Whether it goes on with what `resume` named. False: that is gone, and this one begins empty. */
    resumed: boolean
}

export interface Said {
    /** May be empty when there are pictures. */
    text: string
    /** What it is shown with the words, in the order they name them. A model that cannot see refuses them. */
    pictures?: Shown[]
    /** Your own name for it, given back by its `said`: how you know which turn answered it. */
    ref?: string
}

/** A picture, as the file it came as: a PNG, a JPEG, a WebP or a GIF. */
export interface Shown {
    mime: string
    bytes: Uint8Array
}

export interface Answer {
    /** The `step` of the `run` this answers. */
    step: string
    ok: boolean
    text: string
}

export interface Heard {
    /** What to ask `next` with, once this has been taken in. */
    heard: u32
    happened: Happened[]
}

/**
 * One thing that happened. `kind` says which, and which of the rest it has:
 *
 *   said      a message was taken in — `mark` names it, and `ref` is your own name for it
 *   text      more of the reply — `text`
 *   thinking  more of its reasoning, where the model shows it — `text`
 *   step      it is using a tool of its own — `step`, `tool`, and what it is doing as `activity` and `data`
 *   result    what came of a step — `step`, `ok`, `text`
 *   run       it asks for code to be run, and waits — `step`, and the code as `text`
 *   usage     what the turn has cost so far — `usage`
 *   ended     the turn is over — `why`, and `text` when it failed
 *   began     it started a turn by itself, nothing having been said — `text` is what about; its `ended` follows
 *   background  how many commands and helpers it has going beside the conversation — `running`. While there are
 *             any it may begin a turn at any moment, so keep asking `next`
 */
export interface Happened {
    kind: string
    text?: string
    mark?: string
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
    usage?: Usage
    running?: u32
    /** "done", "interrupted" or "failed". */
    why?: string
}

export interface Usage {
    input: u32
    output: u32
    /** Tokens its context now holds. */
    held: u32
    /** How many it can hold — absent when nobody says. */
    window?: u32
}
