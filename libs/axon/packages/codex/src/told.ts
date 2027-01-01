import type { ConverseSink } from "@arcforge/types"
import { faultOf, type Failure, type Limits } from "./faults"
import { changed, described, patched, type CodexChange } from "./steps"

/** The most of what a step answered that is passed on. Codex has all of it; this is for whoever is watching. */
const SHOWN = 32_000

type Params = Readonly<Record<string, unknown>>
type Tokens = { totalTokens: number; inputTokens: number; outputTokens: number }
type Turn = { id: string; status: "completed" | "interrupted" | "failed" | "inProgress"; error: Failure | null }

/** The things that happen in a conversation, of the kinds told of here. */
type Item = { id: string } & (
    | { type: "agentMessage" }
    | { type: "commandExecution"; command: string; status: string; aggregatedOutput: string | null; exitCode: number | null }
    | { type: "fileChange"; changes: CodexChange[]; status: string }
    | { type: "mcpToolCall"; server: string; tool: string; status: string; result: { content?: Array<{ type?: string; text?: string }> } | null; error: { message: string } | null }
    | { type: "webSearch"; query: string }
    | { type: "imageView"; path: string }
)

/**
 * Told — what Codex says of itself, as what happened in a conversation.
 *
 * A message said mid-turn normally joins the turn, and may just miss it and
 * begin another. So an end is held back while something said is on its way
 * (`sending`), until it is known which turn took it in.
 */
export function Told(opts: { tell: ConverseSink }) {
    const { tell } = opts
    let turn: string | null = null
    /** The newest turn that is over: what the next message comes after. */
    let last: string | null = null
    let sending = 0
    let held: Turn | null = null
    let gone: string | null = null
    let spent = { input: 0, output: 0 }
    /** What it last said of what the person's plan allows. */
    let limits: Limits = {}
    /** Whether its last words were words: two messages in a row are two paragraphs. */
    let speaking = false

    function started(item: Item): void {
        if (item.type === "agentMessage") {
            if (speaking) tell({ kind: "text", text: "\n\n" })
            return
        }
        if (item.type === "commandExecution") step(item.id, "Bash", described("Bash", { command: plain(item.command) }))
        if (item.type === "fileChange") for (const change of item.changes) step(patched(item.id, change.path), "Edit", changed(change))
        if (item.type === "mcpToolCall") step(item.id, `mcp__${item.server}__${item.tool}`, described(`mcp__${item.server}__${item.tool}`, {}))
        if (item.type === "imageView") step(item.id, "Read", described("Read", { file_path: item.path }))
    }

    function completed(item: Item): void {
        if (item.type === "commandExecution") result(item.id, item.status === "completed" && (item.exitCode ?? 0) === 0, item.aggregatedOutput ?? (item.exitCode ? `exit code ${item.exitCode}` : ""))
        if (item.type === "fileChange") for (const change of item.changes) result(patched(item.id, change.path), item.status === "completed", item.status === "completed" ? "" : `the change was ${item.status}`)
        if (item.type === "mcpToolCall") result(item.id, item.error === null && item.status === "completed", item.error?.message ?? written(item.result?.content))
        if (item.type === "imageView") result(item.id, true, "")
        if (item.type === "webSearch") {
            // What it looks for is known only once it has.
            step(item.id, "WebSearch", described("WebSearch", { query: item.query }))
            result(item.id, true, "")
        }
    }

    function step(id: string, tool: string, does: ReturnType<typeof described>): void {
        speaking = false
        tell({ kind: "step", step: id, tool: tool, activity: does.activity, data: JSON.stringify(does.data) })
    }

    function result(id: string, ok: boolean, text: string): void {
        tell({ kind: "result", step: id, ok: ok, text: text.length <= SHOWN ? text : `${text.slice(0, SHOWN)}\n… ${text.length - SHOWN} more characters` })
    }

    function ended(over: Turn): void {
        const mark = { mark: over.id }
        speaking = false
        spent = { input: 0, output: 0 }
        if (over.status === "interrupted") tell({ kind: "ended", why: "interrupted", ...mark })
        else if (over.status === "failed") {
            const fault = faultOf(over.error, limits)
            tell({ kind: "ended", why: "failed", text: fault.message, fault: fault, ...mark })
        }
        else tell({ kind: "ended", why: "done", ...mark })
    }

    const notes: Readonly<Record<string, (params: Params) => void>> = {
        "turn/started": params => { turn = (params.turn as Turn).id },
        "turn/completed": params => {
            const over = params.turn as Turn
            turn = null
            last = over.id
            if (sending > 0) held = over
            else ended(over)
        },
        "item/started": params => started(params.item as Item),
        "item/completed": params => completed(params.item as Item),
        "item/agentMessage/delta": params => {
            speaking = true
            tell({ kind: "text", text: params.delta as string })
        },
        "item/reasoning/summaryTextDelta": params => tell({ kind: "thinking", text: params.delta as string }),
        "item/reasoning/summaryPartAdded": params => { if (params.summaryIndex !== 0) tell({ kind: "thinking", text: "\n\n" }) },
        "account/rateLimits/updated": params => {
            const { primary, secondary } = params.rateLimits as Limits
            limits = { primary: primary ?? limits.primary, secondary: secondary ?? limits.secondary }
        },
        "thread/tokenUsage/updated": params => {
            const usage = params.tokenUsage as { last: Tokens; modelContextWindow: number | null }
            // It says so again on going on with a conversation, of a turn long over.
            if (turn === null) return
            spent = { input: spent.input + usage.last.inputTokens, output: spent.output + usage.last.outputTokens }
            tell({ kind: "usage", usage: { ...spent, held: usage.last.totalTokens, ...(usage.modelContextWindow !== null ? { window: usage.modelContextWindow } : {}) } })
        },
    }

    return {
        /** The turn it is in. */
        get turn() { return turn },
        get last() { return last },
        /** Why nothing more can be said in it, once nothing can. */
        get gone() { return gone },

        hear(method: string, params: Params): void {
            notes[method]?.(params)
        },

        /** It goes on after this turn, which was before our time. */
        after(id: string | null): void {
            last = id
        },

        /** Something said is on its way: `send` answers with the turn that took it in. */
        async sending(send: () => Promise<string>): Promise<void> {
            sending++
            let failure: string | null = null
            const into = await send().catch(cause => {
                failure = cause instanceof Error ? cause.message : String(cause)
                return null
            })
            sending--
            const over = held
            held = null
            if (failure !== null) {
                // The turn it was meant for, if one is still going, ends in its own time and says so then.
                if (turn === null && gone === null) tell({ kind: "ended", why: "failed", text: failure })
                return
            }
            if (over && over.id === into) ended(over)
            else if (last !== into) turn = into
        },

        /** The process ended by itself. */
        stopped(why: string): void {
            const during = turn !== null || sending > 0
            gone = why
            turn = null
            if (during) tell({ kind: "ended", why: "failed", text: why })
        },
    }
}

export type ToldT = ReturnType<typeof Told>

/** A command as it was asked for, out of the shell it is wrapped in. */
function plain(command: string): string {
    const inner = command.match(/^\S+ -l?c ([^]+)$/)?.[1]
    if (inner === undefined) return command
    return /^'[^]*'$/.test(inner) ? inner.slice(1, -1).replaceAll(`'\\''`, "'").replaceAll(`'"'"'`, "'") : inner
}

/** The words of what a tool gave back. */
function written(content: Array<{ type?: string; text?: string }> = []): string {
    return content.map(part => part.text ?? `[${part.type ?? "something"}]`).join("\n")
}
