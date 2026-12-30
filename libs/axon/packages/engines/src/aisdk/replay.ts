import type { AxonEngineCallMade } from "@arcforge/types"
import type { SdkReplyPart, SdkStreamPart } from "./types"

type Kept = NonNullable<SdkReplyPart["providerOptions"]>

/**
 * Replay — a reply put back together from its stream, part by part, as its
 * provider must be sent it again. A model that asked for a call goes on from
 * its own reasoning, which some providers sign and refuse the next request
 * without.
 */
export function Replay() {
    const parts: SdkReplyPart[] = []
    /** Parts still being written, by the stream's id for each. */
    const open = new Map<string, Extract<SdkReplyPart, { text: string }>>()
    const calls: AxonEngineCallMade[] = []

    function writing(type: "text" | "reasoning", id: string): Extract<SdkReplyPart, { text: string }> {
        const key = `${type}:${id}`
        const known = open.get(key)
        if (known) return known
        const part = { type: type, text: "" }
        open.set(key, part)
        parts.push(part)
        return part
    }

    return {
        calls: calls,

        take(part: SdkStreamPart): void {
            const kept = "providerMetadata" in part ? part.providerMetadata as Kept | undefined : undefined
            if (part.type === "text-delta" || part.type === "reasoning-delta" || part.type === "reasoning-start" || part.type === "reasoning-end" || part.type === "text-end") {
                const one = writing(part.type.startsWith("text") ? "text" : "reasoning", part.id)
                if ("delta" in part) one.text += part.delta
                if (kept) one.providerOptions = merged(one.providerOptions, kept)
                if (part.type.endsWith("-end")) open.delete(`${one.type}:${part.id}`)
            }
            if (part.type === "tool-call") {
                calls.push({ id: part.toolCallId, name: part.toolName, input: part.input })
                parts.push({ type: "tool-call", toolCallId: part.toolCallId, toolName: part.toolName, input: parsed(part.input), ...(kept ? { providerOptions: kept } : {}) })
            }
        },

        /** The whole of it. Empty parts are dropped unless a provider signed them. */
        whole: (): SdkReplyPart[] => parts.filter(part => part.type === "tool-call" || part.text !== "" || part.providerOptions !== undefined),
    }
}

function merged(before: Kept | undefined, more: Kept): Kept {
    return Object.fromEntries([...new Set([...Object.keys(before ?? {}), ...Object.keys(more)])].map(name => [name, { ...before?.[name], ...more[name] }]))
}

/** Its input as an object, which is all a provider takes back. What the model wrote instead goes to whoever answers the call. */
function parsed(input: string): unknown {
    try {
        return JSON.parse(input)
    } catch {
        return {}
    }
}
