import { err } from "@arcforge/err"
import type { Message, Talking, Turn } from "@arcforge/platform/build/runtime"

type Script = { name: string; args: Record<string, unknown>; settle(cause?: unknown): void }

/** A message, and the channel it comes on when that is not the person's own. */
export type Said = Message & { channel?: string }

type Job = { kind: "messages"; message: Said } | { kind: "script"; script: Script }

export type TalkOpts = {
    /** A mind on its own clock takes what it's told at any moment: nothing waits. */
    continuous: boolean
    /** Start a turn with something said. Settles when the turn does. */
    request(message: Said): Promise<{ interrupted?: boolean } | void>
    /** Add something to the turn under way. Null where an agent can't be told mid-turn. */
    ingest: ((message: Said) => Promise<void>) | null
    script(name: string, args: Record<string, unknown>): Promise<void>
    interrupt(): void
    /** Let what the turn is waiting on go on in the background. */
    background(): Promise<boolean>
    /** The newest thing in the conversation, by its number in the log. */
    newest(): number | undefined
    /** Where things stand is different now. */
    changed(): void
}

/** Turns remembered. */
const KEPT_TURNS = 200

/**
 * Talk — one agent's queue: what is said to it, by whoever says it, in the order it was said.
 *
 * An agent runs one turn at a time. What is said during one waits, and joins it at its next step;
 * whatever is still waiting when it ends (it finished, failed, or was stopped) starts the next.
 * So stopping a turn sends what is waiting now.
 *
 * A script is a turn of its own: nothing said joins it, and what was said after it waits for all of it.
 */
export function Talk(opts: TalkOpts) {
    let queue: Job[] = []
    let active: Job | null = null
    let interrupted = false
    let gone = false
    /** Told once the words of the turn being started are in the log. */
    let admitted: (() => void) | null = null
    /** Turns nothing said here began: the agent's own, or another caller's. */
    const outside = new Set<string>()
    /** What a mind on its own clock is waiting on. */
    let working = 0
    /** When this stretch of work began, if words began it. */
    let since: number | null = null
    let turns: Turn[] = []
    /** Something has been said to it here. */
    let spoken = false
    /** What it has going beside the conversation. */
    let beside = 0

    const busy = (): boolean => opts.continuous ? working > 0 : active !== null || outside.size > 0

    function enqueue(job: Job): void {
        const tail = queue.at(-1)
        // Said one after another, they are one thing said. Pictures are numbered within their own message, so those stay apart.
        const joins = job.kind === "messages" && tail?.kind === "messages" && job.message.stimuli.length === 0 && tail.message.stimuli.length === 0 && job.message.channel === tail.message.channel
        if (joins) queue = [...queue.slice(0, -1), { kind: "messages", message: { ...tail.message, content: [...tail.message.content, ...job.message.content] } }]
        else queue = [...queue, job]
        opts.changed()
    }

    /** Start one job. Settles with it, and rejects as it does. */
    function start(job: Job): Promise<void> {
        active = job
        interrupted = false
        opts.changed()
        const done = perform(job)
        done.catch(() => { /* a turn's failure is in the log, and a script's goes to who asked for it */ }).finally(() => {
            active = null
            // One turn at a time: whatever the agent was running ended with this.
            outside.clear()
            next()
        })
        return done
    }

    async function perform(job: Job): Promise<void> {
        if (job.kind === "messages") {
            if ((await opts.request(job.message))?.interrupted) interrupted = true
            return
        }
        try {
            await opts.script(job.script.name, job.script.args)
            job.script.settle()
        } catch (cause) {
            job.script.settle(cause)
            throw cause
        }
    }

    function next(): void {
        if (gone || active || outside.size > 0) return
        const [job, ...rest] = queue
        if (job) {
            queue = rest
            void start(job).catch(() => {})
            return
        }
        const last = opts.newest()
        if (since !== null && !interrupted && last !== undefined) {
            turns = [...turns.filter(turn => turn.afterSeq !== last), { afterSeq: last, durationMs: Date.now() - since }].slice(-KEPT_TURNS)
        }
        since = null
        opts.changed()
    }

    /** What was said before any script waiting, added to the turn under way. */
    async function join(): Promise<void> {
        if (!opts.ingest || active?.kind === "script") return
        const until = queue.findIndex(job => job.kind === "script")
        const held = (until < 0 ? queue : queue.slice(0, until)).filter(job => job.kind === "messages")
        if (held.length === 0) return
        // Taken before it is sent, so a second step cannot send it twice.
        queue = queue.slice(held.length)
        opts.changed()
        for (const [index, job] of held.entries()) {
            try {
                await opts.ingest(job.message)
            } catch {
                // The turn is ending, or could not take it: it starts the next one instead.
                queue = [...held.slice(index), ...queue]
                opts.changed()
                next()
                return
            }
        }
    }

    return {
        state: (): Talking => ({
            queued: queue.flatMap(job => job.kind === "script" ? [`Script(${JSON.stringify(job.script.name)})`] : job.message.content),
            busy: busy(),
            interrupted: interrupted,
            turns: turns,
            background: beside,
        }),

        /** What is said and waits, whole. A script is not: whoever asked for it is told it did not run. */
        waiting: (): Said[] => queue.flatMap(job => job.kind === "messages" ? [job.message] : []),

        /** Whether anything has been said to it since it came up, in its log yet or not. */
        get spoken(): boolean { return spoken },

        /** Say something. Resolves once it is in the agent's log, or in the queue. */
        async say(message: Said): Promise<void> {
            spoken = true
            if (opts.continuous) {
                if (!opts.ingest) throw err("NOT_WIRED", { detail: "this agent runs on its own clock, and can't be told things from here" })
                interrupted = false
                await opts.ingest(message)
                return
            }
            if (busy()) return enqueue({ kind: "messages", message: message })
            since = Date.now()
            const heard = new Promise<void>(resolve => { admitted = resolve })
            await Promise.race([heard, start({ kind: "messages", message: message })])
        },

        /** Run one of its scripts, after whatever is under way. Settles with the script. */
        script(name: string, args: Record<string, unknown>): Promise<void> {
            return new Promise((resolve, reject) => {
                const job: Job = { kind: "script", script: { name: name, args: args, settle: cause => cause === undefined ? resolve() : reject(cause) } }
                if (busy()) enqueue(job)
                else void start(job).catch(() => {})
            })
        },

        /** Stop the turn under way. What is waiting starts the next. False when there was nothing to stop. */
        interrupt(): boolean {
            if (!busy()) return false
            if (queue.length === 0) interrupted = true
            opts.interrupt()
            opts.changed()
            return true
        },

        /** Let what the turn under way is waiting on go on in the background. False when there is nothing that can. */
        async background(): Promise<boolean> {
            return busy() && await opts.background()
        },

        /** Something the agent committed. */
        heard(type: string, event: unknown): void {
            if (type === "cognet:stimulus:text") {
                admitted?.()
                admitted = null
            } else if (type === "cognet:activity") {
                const now = (event as { data: { working: string[] } }).data.working.length
                if ((now > 0) === (working > 0)) { working = now; return }
                working = now
                opts.changed()
            } else if (type === "axon:background") {
                beside = (event as { data: { running: number } }).data.running
                opts.changed()
            } else if (type === "cognet:tick:complete") {
                if (queue.length > 0) void join()
            } else if (type.startsWith("kernel:run:")) {
                if (active) return
                const run = (event as { context?: { runId?: string } }).context?.runId ?? ""
                if (type === "kernel:run:start") outside.add(run)
                else outside.delete(run)
                if (outside.size === 0) next()
                else opts.changed()
            }
        },

        /** The agent is gone: nothing more is sent, and whoever waits on a script is told. */
        dispose(): void {
            gone = true
            const cause = err("SESSION_NOT_RUNNING", { detail: "the agent stopped before this script ran" })
            for (const job of queue) if (job.kind === "script") job.script.settle(cause)
            if (active?.kind === "script") active.script.settle(cause)
            queue = []
        },
    }
}

export type TalkT = ReturnType<typeof Talk>
