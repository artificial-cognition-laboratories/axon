import { err } from "@arcforge/err"
import { faulted } from "@arcforge/kernel"
import type { AxonSessionT } from "@arcforge/session"
import type { AxonEngineMessage, AxonEventMap, ConverseBrief, ConverseEntry, ConverseHappened, ConverseSaid, ConverseServing, ConverseUsage } from "@arcforge/types"
import { rendered } from "./loop/render"

type TurnsOpts = {
    session: AxonSessionT
    /** What the conversation was opened with. */
    brief: ConverseBrief
    /** What answers now. */
    serving(): ConverseServing
}

type Turn = { spanId: string; began: number; firstAt: number | null; provider: string; model: string; text: string; thinking: string; usage: ConverseUsage | null; /** What the model was sent for it. */ sent: AxonEngineMessage[]; written: Promise<unknown> }

/**
 * Turns — one conversation's turns, on the record.
 *
 * A turn a model takes on its own side is still an engine call this agent
 * made: it took time, read tokens, and was answered by a model. So it is
 * recorded as one, and everything that reads engine calls — the trace, the
 * context meter, `axon debug` — sees it with no knowledge of this kind.
 *
 * What it was sent is recorded with it, and only that: what the model already
 * held of the conversation is in the turns before, and would be written again
 * with every one.
 */
export function Turns(opts: TurnsOpts) {
    let turn: Turn | null = null
    /** When the model began summing up what is old in the conversation, while it is. */
    let compacting: number | null = null
    let compactions: Promise<unknown> = Promise.resolve()
    /** What it is told once, with the first thing said to it. */
    let opening: AxonEngineMessage[] = [{ role: "system", content: opts.brief.instructions }, ...worded(opts.brief.past.missed)]

    /** One line of a turn's record, after the ones before it. Nobody awaits a record: one that cannot be written is raised. */
    function write(of: Turn, commit: () => Promise<unknown>): void {
        of.written = of.written.then(commit).catch(cause => { opts.session.reportError(err("SESSION_WRITE_FAILED", { cause: cause, context: { type: "kernel:engine", spanId: of.spanId } })) })
    }

    /** A line of a compaction's record, after the ones before it. */
    function compaction<K extends "axon:compact:start" | "axon:compact:complete" | "axon:compact:failed">(type: K, data: AxonEventMap[K]): void {
        compactions = compactions.then(() => opts.session.commit(type, data)).catch(cause => { opts.session.reportError(err("SESSION_WRITE_FAILED", { cause: cause, context: { type: type } })) })
    }

    /** The conversation grew too long for the model, and what is old in it is being summed up: begun, done, or cut off by the turn ending. */
    function compacted(happened: ConverseHappened): void {
        if (happened.kind === "compacting") {
            compacting = Date.now()
            compaction("axon:compact:start", {})
            return
        }
        if (compacting === null) return
        const durationMs = Date.now() - compacting
        if (happened.kind === "compacted") {
            compacting = null
            compaction("axon:compact:complete", { durationMs: durationMs, ...(happened.before !== undefined ? { before: happened.before } : {}), ...(happened.after !== undefined ? { after: happened.after } : {}) })
        } else if (happened.kind === "ended") {
            compacting = null
            const detail = happened.why === "interrupted" ? "the turn was stopped while it was being summed up" : happened.text ?? "the turn ended while it was being summed up"
            compaction("axon:compact:failed", { durationMs: durationMs, error: err("CONVERSATION_COMPACT_FAILED", { detail: detail }) })
        }
    }

    function begin(): void {
        const { provider, model } = opts.serving()
        const one: Turn = { spanId: Bun.randomUUIDv7(), began: Date.now(), firstAt: null, provider: provider, model: model, text: "", thinking: "", usage: null, sent: opening, written: Promise.resolve() }
        turn = one
        opening = []
        write(one, () => opts.session.commit("kernel:engine:start", { provider: provider, model: model }, { spanId: one.spanId }))
    }

    /** All that was sent for the turn so far: more can be said in the middle of one. */
    function give(of: Turn, said: ConverseSaid): void {
        of.sent = [...of.sent, ...worded([{ kind: "said", ...said }])]
        const { sent } = of
        write(of, () => opts.session.commit("kernel:engine:input", { messages: sent }, { spanId: of.spanId }))
    }

    function end(of: Turn, happened: ConverseHappened): void {
        turn = null
        const durationMs = Date.now() - of.began
        const { usage } = of
        if (happened.why === "failed") {
            const fault = { ...(happened.fault ?? { code: "UNKNOWN" as const, message: happened.text ?? "the turn failed without saying why", retryable: false }), provider: of.provider, model: of.model }
            write(of, () => opts.session.commit("kernel:engine:failed", { attempts: 1, fault: fault, durationMs: durationMs }, { spanId: of.spanId }))
            // No call is waiting to be refused with it, and the person is: it is raised where it is known.
            opts.session.reportError(faulted(fault) ?? err("MODEL_TURN_FAILED", { detail: fault.message, context: { provider: of.provider, model: of.model } }))
            return
        }
        write(of, () => opts.session.commit("kernel:engine:complete", {
            attempts: 1,
            text: of.text,
            ...(of.thinking ? { thinking: of.thinking } : {}),
            stopReason: happened.why === "interrupted" ? "abort" : "end",
            meta: {
                provider: of.provider,
                model: of.model,
                durationMs: durationMs,
                ...(of.firstAt !== null ? { firstTokenMs: of.firstAt - of.began } : {}),
                ...(usage ? { tokens: { in: usage.input, out: usage.output, total: usage.input + usage.output }, ...(usage.window !== undefined ? { context: { held: usage.held, window: usage.window } } : {}) } : {}),
            },
            durationMs: durationMs,
        }, { spanId: of.spanId }))
    }

    return {
        watch(happened: ConverseHappened, said?: ConverseSaid): void {
            compacted(happened)
            if ((happened.kind === "said" || happened.kind === "began") && !turn) begin()
            if (!turn) return
            if (said) give(turn, said)
            if (happened.kind === "began" && happened.text) give(turn, { text: happened.text })
            if (happened.kind === "text" || happened.kind === "thinking") {
                turn.firstAt ??= Date.now()
                turn[happened.kind] += happened.text ?? ""
            }
            if (happened.kind === "usage") turn.usage = happened.usage ?? null
            if (happened.kind === "ended") end(turn, happened)
        },
    }
}

export type TurnsT = ReturnType<typeof Turns>

/** Entries as the messages a model reads them as. A picture is named, never copied: the transcript has it. */
function worded(entries: readonly ConverseEntry[]): AxonEngineMessage[] {
    const named = entries.map((entry): ConverseEntry => entry.kind === "said" && entry.pictures?.length
        ? { kind: "said", text: [...entry.pictures.map(picture => `[a picture, ${picture.mime}]`), entry.text].join("\n") }
        : entry)
    return rendered(named, { sees: false, called: new Map(), runs: "tag" })
}
