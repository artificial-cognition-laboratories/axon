import type { SDKAssistantMessage, SDKMessage, SDKPartialAssistantMessage, SDKResultMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk"
import type { ConverseSink } from "@arcforge/types"
import type { OutboxT } from "./outbox"
import { described } from "./steps"

/** The most of what a step answered that is passed on. Claude has all of it; this is for whoever is watching. */
const SHOWN = 32_000

/** What went wrong, where the person can do something about it and Claude's own words assume its own screen. */
const PLAINLY: Readonly<Record<string, string>> = {
    authentication_failed: "Claude is not signed in on this machine. Run `claude` in a terminal and sign in, then try again.",
    oauth_org_not_allowed: "The organisation Claude is signed in to does not allow this. Run `claude` in a terminal to sign in to another.",
}

type ToldOpts = {
    tell: ConverseSink
    /** Our own tool: told of when it asks, not as one of Claude's steps. */
    ours: string
    outbox: OutboxT
}

/**
 * Told — what Claude says of itself, as what happened in a conversation.
 *
 * The reply is told as it is written, from the pieces; steps from the whole
 * messages, where their input is complete.
 */
export function Told(opts: ToldOpts) {
    const { tell, outbox } = opts
    /** Steps that are our own tool's: their results are not told either. */
    const ours = new Set<string>()
    /** The newest thing in the conversation: what the next message comes after. */
    let last: string | null = null
    let held = 0
    /** Why a turn that is failing is failing, from the message that says so. */
    let failing: string | null = null
    let stopping = false
    let ended: string | null = null

    function piece(message: SDKPartialAssistantMessage): void {
        const { event } = message
        if (message.parent_tool_use_id !== null) return
        if (event.type === "message_start") {
            const { usage } = event.message
            held = usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0)
        }
        if (event.type !== "content_block_delta") return
        if (event.delta.type === "text_delta" && event.delta.text !== "") tell({ kind: "text", text: event.delta.text })
        if (event.delta.type === "thinking_delta" && event.delta.thinking !== "") tell({ kind: "thinking", text: event.delta.thinking })
    }

    function assistant(message: SDKAssistantMessage): void {
        const within = message.parent_tool_use_id
        if (within === null) last = message.uuid
        if (message.error) failing = PLAINLY[message.error] ?? written(message.message.content)
        for (const block of message.message.content) {
            if (block.type !== "tool_use") continue
            if (block.name === opts.ours) {
                ours.add(block.id)
                continue
            }
            const does = described(block.name, (block.input ?? {}) as Record<string, unknown>)
            tell({ kind: "step", step: block.id, tool: block.name, ...(does ? { activity: does.activity, data: JSON.stringify(does.data) } : {}), ...(within !== null ? { within: within } : {}) })
        }
    }

    function user(message: SDKUserMessage): void {
        const within = message.parent_tool_use_id
        if (within === null && message.uuid) last = message.uuid
        if (typeof message.message.content === "string") return
        for (const block of message.message.content) {
            if (block.type !== "tool_result" || ours.delete(block.tool_use_id)) continue
            tell({ kind: "result", step: block.tool_use_id, ok: block.is_error !== true, text: shown(written(block.content)), ...(within !== null ? { within: within } : {}) })
        }
    }

    function result(message: SDKResultMessage): void {
        const window = Math.max(0, ...Object.values(message.modelUsage).map(one => one.contextWindow))
        const input = message.usage.input_tokens + message.usage.cache_read_input_tokens + message.usage.cache_creation_input_tokens
        tell({ kind: "usage", usage: { input: input, output: message.usage.output_tokens, held: held, window: window } })

        const stopped = stopping
        const failure = failing
        stopping = false
        failing = null
        outbox.settle(message.user_message_uuids ?? null)
        // Something said has yet to be answered: another turn follows, and this was not the end.
        if (outbox.owed && !stopped && !message.is_error) return
        outbox.settle(null)
        const mark = last !== null ? { mark: last } : {}
        if (stopped) tell({ kind: "ended", why: "interrupted", ...mark })
        else if (message.subtype !== "success") tell({ kind: "ended", why: "failed", text: failure ?? (message.errors.join("\n") || message.subtype), ...mark })
        else if (message.is_error) tell({ kind: "ended", why: "failed", text: failure ?? message.result, ...mark })
        else tell({ kind: "ended", why: "done", ...mark })
    }

    return {
        /** The newest thing in the conversation, once anything has been said in it here. */
        get last() { return last },
        /** Why nothing more can be said in it, once nothing can. */
        get ended() { return ended },

        hear(message: SDKMessage): void {
            if (message.type === "stream_event") piece(message)
            else if (message.type === "assistant") assistant(message)
            else if (message.type === "user") user(message)
            else if (message.type === "result") result(message)
        },

        /** The turn in progress is being stopped: that is how its end is to be read. */
        stopping(): void {
            stopping = true
        },

        /** The process ended by itself. */
        gone(why: string): void {
            ended = why
            if (!outbox.owed) return
            outbox.settle(null)
            tell({ kind: "ended", why: stopping ? "interrupted" : "failed", ...(stopping ? {} : { text: failing ?? why }) })
        },
    }
}

/** The words of a message's content. */
function written(content: unknown): string {
    if (typeof content === "string") return content
    if (!Array.isArray(content)) return ""
    return content.map(block => block.type === "text" ? block.text as string : `[${String(block.type)}]`).join("\n")
}

function shown(text: string): string {
    return text.length <= SHOWN ? text : `${text.slice(0, SHOWN)}\n… ${text.length - SHOWN} more characters`
}
