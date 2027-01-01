import type { SDKAssistantMessage, SDKMessage, SDKPartialAssistantMessage, SDKRateLimitInfo, SDKResultMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk"
import type { AxonEngineFault, ConverseHappened, ConverseSink } from "@arcforge/types"
import { faultOf } from "./faults"
import type { OutboxT } from "./outbox"
import { described } from "./steps"

/** The `mark` of the first message: there is nothing before it to go on from. */
export const START = "start"

/** The most of what a step answered that is passed on. Claude has all of it; this is for whoever is watching. */
const SHOWN = 32_000

type ToldOpts = {
    tell: ConverseSink
    /** It goes on with a conversation Claude already has: its first message then comes after what is there. */
    resumed: boolean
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
    let failing: { error: SDKAssistantMessage["error"]; said: string } | null = null
    /** What it last said of what the person's plan allows. */
    let limit: SDKRateLimitInfo | null = null
    let stopping = false
    /** In a turn Claude began itself: something in the background finished, or it had asked to be woken. */
    let own = false
    /** What it was last told of a task, which is what it begins one about. */
    let about = ""
    let ended: string | null = null
    /** Claude is summing up what is old in the conversation, having run out of room. */
    let compacting = false
    /** Sent, and not taken in yet: a message said while Claude works waits until it can be read. In the order sent. */
    const waiting: Array<{ uuid: string; ref?: string }> = []

    /**
     * Claude has read these, or `all` of what is waiting. Only now is it said: a
     * message that sits in Claude's queue while a command runs is not yet part
     * of the conversation, and is told where it joined it.
     */
    function taken(uuids: readonly string[] | "all"): void {
        for (const one of [...waiting]) {
            if (uuids !== "all" && !uuids.includes(one.uuid)) continue
            waiting.splice(waiting.indexOf(one), 1)
            tell({ kind: "said", ...(one.ref !== undefined ? { ref: one.ref } : {}), ...(last !== null ? { mark: last } : opts.resumed ? {} : { mark: START }) })
        }
    }

    function piece(message: SDKPartialAssistantMessage): void {
        const { event } = message
        if (message.parent_tool_use_id !== null) return
        if (event.type === "message_start") {
            opened()
            const { usage } = event.message
            held = usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0)
        }
        if (event.type !== "content_block_delta") return
        if (event.delta.type === "text_delta" && event.delta.text !== "") tell({ kind: "text", text: event.delta.text })
        if (event.delta.type === "thinking_delta" && event.delta.thinking !== "") tell({ kind: "thinking", text: event.delta.thinking })
    }

    function assistant(message: SDKAssistantMessage): void {
        const within = message.parent_tool_use_id
        if (within === null) {
            opened()
            last = message.uuid
        }
        if (message.error) failing = { error: message.error, said: written(message.message.content) }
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

    /** What the turn is failing of, by all that is known of it by now. */
    function fault(): AxonEngineFault | null {
        return failing && faultOf(failing.error, failing.said, limit)
    }

    /** It has begun to answer. With nothing said and waiting, it is a turn nobody here asked for. */
    function opened(): void {
        if (outbox.owed || own) return
        own = true
        tell({ kind: "began", text: about })
        about = ""
    }

    function result(message: SDKResultMessage): void {
        // An older Claude names nothing it took in: a turn that ended took in all it could.
        taken(message.user_message_uuids ?? "all")
        const window = Math.max(0, ...Object.values(message.modelUsage).map(one => one.contextWindow))
        const input = message.usage.input_tokens + message.usage.cache_read_input_tokens + message.usage.cache_creation_input_tokens
        tell({ kind: "usage", usage: { input: input, output: message.usage.output_tokens, held: held, window: window } })

        const stopped = stopping
        const failure = fault()
        stopping = false
        failing = null
        // A turn of its own that names no message of ours took none in: what was said during it is still to be answered.
        outbox.settle(message.user_message_uuids ?? (own ? [] : null))
        own = false
        // Something said has yet to be answered: another turn follows, and this was not the end.
        if (outbox.owed && !stopped && !message.is_error) return
        outbox.settle(null)
        const mark = last !== null ? { mark: last } : {}
        if (stopped) tell({ kind: "ended", why: "interrupted", ...mark })
        else if (message.subtype !== "success") tell({ kind: "ended", ...failed(failure, message.errors.join("\n") || message.subtype), ...mark })
        else if (message.is_error) tell({ kind: "ended", ...failed(failure, message.result), ...mark })
        else tell({ kind: "ended", why: "done", ...mark })
    }

    return {
        /** The newest thing in the conversation, once anything has been said in it here. */
        get last() { return last },
        /** Why nothing more can be said in it, once nothing can. */
        get ended() { return ended },
        /** Whether it is in a turn, whoever began it. */
        get turning() { return outbox.owed || own },

        /** Sent to Claude, under `uuid`. It is told as said once Claude takes it in. */
        sent(uuid: string, ref?: string): void {
            waiting.push({ uuid: uuid, ...(ref !== undefined ? { ref: ref } : {}) })
        },

        hear(message: SDKMessage): void {
            // Which messages it has taken in, from whichever says so first: a message's own start, or a frame listing them.
            const begun = started(message)
            if (begun !== null) taken([begun])
            else if ("user_message_uuids" in message && Array.isArray(message.user_message_uuids) && message.type !== "result") taken(message.user_message_uuids)
            if (message.type === "stream_event") piece(message)
            else if (message.type === "assistant") assistant(message)
            else if (message.type === "user") user(message)
            else if (message.type === "result") result(message)
            else if (message.type === "rate_limit_event") limit = message.rate_limit_info
            else if (message.type === "system" && message.subtype === "task_notification") about = message.summary
            else if (message.type === "system" && message.subtype === "status" && message.status === "compacting" && !compacting) {
                compacting = true
                tell({ kind: "compacting" })
            } else if (message.type === "system" && message.subtype === "compact_boundary") {
                compacting = false
                const { pre_tokens, post_tokens } = message.compact_metadata
                tell({ kind: "compacted", before: pre_tokens, ...(post_tokens !== undefined ? { after: post_tokens } : {}) })
            }
        },

        /** The turn in progress is being stopped: that is how its end is to be read. */
        stopping(): void {
            stopping = true
        },

        /** The process ended by itself. */
        gone(why: string): void {
            ended = why
            if (!outbox.owed && !own) return
            own = false
            outbox.settle(null)
            tell({ kind: "ended", ...(stopping ? { why: "interrupted" as const } : failed(fault(), why)) })
        },
    }
}

/** How a turn that failed ended: by what Claude said was wrong, or, where it named nothing, by how it stopped. */
function failed(fault: AxonEngineFault | null, otherwise: string): Pick<ConverseHappened, "why" | "text" | "fault"> {
    return fault ? { why: "failed", text: fault.message, fault: fault } : { why: "failed", text: otherwise }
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

/**
 * The message Claude says it has begun on, or null for anything else. Not
 * among the SDK's declared messages, so its shape is checked here, where it
 * arrives.
 */
function started(message: object): string | null {
    const { type, state, command_uuid } = message as Record<string, unknown>
    return type === "command_lifecycle" && state === "started" && typeof command_uuid === "string" ? command_uuid : null
}
