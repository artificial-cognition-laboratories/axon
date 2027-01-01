/**
 * Talk — one conversation, as the systems that keep it hand it on.
 *
 * Out: a `message` is heard, becomes an `utterance`, and its `delivery` says
 * how that went. Back: what the model did comes in a `batch` at a time. The
 * `conversation` is where both leave things.
 */

/** Something said to this agent. */
export interface Message {
    /** What the mind received it as: how it is told apart when it is done with. */
    seq: u32
    /** Empty for a picture, which comes on its own after the words it was sent with. */
    text: string
    pictures: Shown[]
}

/** A picture, as the file it came as: `converse@1`'s `Shown`. */
interface Shown {
    mime: string
    bytes: Uint8Array
}

/** Who the model is here, on top of what it already is. */
export interface Brief {
    instructions: string
}

/** What is to be said to the model, whole. */
export interface Utterance {
    /** Our name for it: the model's side gives it back when it takes it in. */
    ref: string
    text: string
    pictures: Shown[]
    /** The messages it answers for. */
    seqs: u32[]
}

/** Messages with nobody to say them to yet. */
export interface Waiting {
    messages: Message[]
}

/** How saying one went. */
export interface Delivery {
    ref: string
    seqs: u32[]
    /** The conversation it was said in. Empty when it was not said. */
    id: string
    /** The conversation was opened to say it, so its events are counted from the beginning. */
    opened: boolean
    /** "said"; "stopped" by the person before it was; or "failed" — which whoever failed it has told the person. */
    outcome: string
}

/** What a turn has cost, and how full the model's context is: `converse@1`'s `Usage`. */
interface Cost {
    input: u32
    output: u32
    held: u32
    /** 0 when nobody says. */
    window: u32
}

/**
 * One thing the model did: `converse@1`'s `Happened`, which says what each
 * kind carries. Written again here because what a mind believes is declared
 * by the mind; `listen` does not compile if the two part.
 */
interface Happening {
    kind: string
    text?: string
    mark?: string
    ref?: string
    step?: string
    within?: string
    tool?: string
    activity?: string
    data?: string
    ok?: boolean
    usage?: Cost
    why?: string
    running?: u32
}

/** What the model did since the last one, in order. */
export interface Batch {
    /** Which this is. An empty one still counts: it is what starts the next. */
    round: u32
    /** What to ask for the next with. */
    heard: u32
    happened: Happening[]
    /** Nothing more can be heard: asking failed, and whoever failed it has told the person. */
    gone: boolean
}

/** An utterance not yet answered. */
interface Owed {
    ref: string
    seqs: u32[]
}

/** Where the conversation stands. */
export interface Conversation {
    /** Empty until there is one. */
    id: string
    working: boolean
    /** The model is in a turn nobody asked for. */
    own: boolean
    /** Commands and helpers it has going beside the conversation. */
    background: u32
    /** It may begin a turn by itself: it has had something going beside the conversation, and no turn has ended since. */
    expecting: boolean
    heard: u32
    round: u32
    /** Said, and not yet answered. */
    owed: Owed[]
    /** The refs the model has taken into the turn it is in. */
    taken: string[]
    /** The messages this change found the model had read: said, and not answered yet. */
    read: u32[]
    /** Refs whose turn was over before their delivery had landed. */
    over: string[]
    /** Those of them whose turn failed. */
    broken: string[]
    /** The messages this change finished with. */
    settled: u32[]
    /** The messages it gave up on: the model could not answer them. */
    failed: u32[]
    /** Tokens the model's context holds, and can. */
    held: u32
    window: u32
}

/** One thing the model did with a tool of its own. */
export interface Step {
    id: string
    activity: string
    /** A helper of the model's took it. */
    helper: boolean
    /** "running", "done", "failed" — or "stopped", when its turn ended without it. */
    state: string
}

/** Every step of the turn in progress, or of the last one. */
export interface Work {
    steps: Step[]
    /** The steps this change stopped: under way when the turn ended. */
    stopped: string[]
    /** Whether the turn they were taken in has ended. */
    over: boolean
    /** The files it changed. */
    changed: string[]
}

/** Code the model asked to run in the agent, and waits on. */
export interface Request {
    step: string
    code: string
}

/** The reply being written: which it is, so its pieces are read as one. Empty between replies. */
export interface Reply {
    of: string
}
