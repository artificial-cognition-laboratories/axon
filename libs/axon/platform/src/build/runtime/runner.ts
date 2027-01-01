import type { AxonStimulusInput } from "@arcforge/types"
import type { DuringOptions } from "../project/watcher"
import type { LinkedRuntime } from "./agent"
import type { EscalationHandler } from "./escalations"
import type { BootProgress, UnitTiming } from "./progress"

/** Something said to an agent: its words, and what was shown or played along with them. */
export type Message = { content: string[]; stimuli: AxonStimulusInput[] }

/** How long a turn took, by the last thing said in it. */
export type Turn = { afterSeq: number; durationMs: number }

/** Where talking to an agent stands, the same for everyone talking to it. */
export type Talking = {
    /** What waits for the turn to end, in order. */
    queued: string[]
    /** It is at work. */
    busy: boolean
    /** The last turn was stopped by a person. */
    interrupted: boolean
    turns: Turn[]
    /** Commands and helpers it has going beside the conversation. */
    background: number
}

/** Talking to an agent that others may be talking to as well: one queue, whoever speaks. */
export type AgentTalk = {
    state(): Talking
    onChange(listener: () => void): () => void
    /** Resolves once it is in the agent's log, or in its queue. */
    say(message: Message): Promise<void>
    /** Run one of its scripts, after whatever is under way. Settles with the script. */
    script(name: string, args: Record<string, unknown>): Promise<void>
    /** Stop the turn under way; what is waiting starts the next. False when there is nothing to stop. */
    interrupt(): boolean
    /** Let what the turn is waiting on go on in the background. False when there is nothing that can. */
    background(): Promise<boolean>
}

/** An agent another process runs, as everyone who has it open holds it. */
export type HeldRuntime = LinkedRuntime & {
    talk: AgentTalk
    /** The folder its work is done in, chosen by whoever started it. */
    workspace: string
    /** Whether whoever runs it can be reached. Down, it is being tried again. */
    wire: { readonly up: boolean; onChange(listener: () => void): () => void }
    /** Close this end. `quit`: whoever started it is done with it, so it stops unless someone else has it open. */
    leave(how: "quit" | "detach"): Promise<void>
    /** The agent stopped, or can no longer be reached. */
    ended: Promise<void>
}

export type RunInput = {
    /** The agent's project folder. */
    root: string
    session: string
    workspace?: string
    /** Laid over the agent's own `.env`. */
    env?: Readonly<Record<string, string>>
    control?: { port: number; token: string }
    onProgress?: (progress: BootProgress) => void
    onTiming?: (timing: UnitTiming) => void
    /** How an approval is put to the person here. `signal`: it was answered somewhere else. */
    ask: (request: Parameters<EscalationHandler>[0], signal: AbortSignal) => ReturnType<EscalationHandler> | null
}

/**
 * AgentRunner — what runs this platform's agents, when it does not run them itself: the machine's
 * daemon, for a surface people come and go from.
 */
export type AgentRunner = {
    /** Open an agent: one already running is joined, any other is started. */
    open(input: RunInput): Promise<HeldRuntime>
    /** Leave an agent's folder be while `work` rewrites it: nobody reloads what is half written. */
    undisturbed<T>(root: string, work: () => Promise<T>, options?: DuringOptions): Promise<T>
}
