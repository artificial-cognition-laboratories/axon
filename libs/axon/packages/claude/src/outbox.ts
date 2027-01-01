import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk"

/**
 * Outbox — what is said to Claude, and which of it is still owed a reply.
 *
 * A message said mid-turn usually joins the turn, and sometimes just misses
 * it and begins the next. The end of a turn says which messages it took in,
 * and not whether more are on their way, so that is known from here: the
 * conversation is at rest when nothing is owed.
 */
export function Outbox() {
    const waiting: SDKUserMessage[] = []
    const owed = new Set<string>()
    let wake: (() => void) | null = null
    let over = false

    return {
        get owed() { return owed.size > 0 },

        /** Put it on its way; the id it goes under, which Claude names it by when it takes it in. */
        say(content: SDKUserMessage["message"]["content"]): string {
            const uuid = crypto.randomUUID()
            owed.add(uuid)
            waiting.push({ type: "user", uuid: uuid, message: { role: "user", content: content }, parent_tool_use_id: null })
            wake?.()
            return uuid
        },

        /** A turn ended, having taken these in. Null: it did not say which, so it is taken to be all of them. */
        settle(taken: readonly string[] | null): void {
            if (!taken) owed.clear()
            else for (const uuid of taken) owed.delete(uuid)
        },

        /** What is read as Claude's input, for as long as the conversation is open. */
        async *messages(): AsyncGenerator<SDKUserMessage> {
            while (!over) {
                while (waiting.length > 0) yield waiting.shift()!
                if (over) return
                await new Promise<void>(resolve => { wake = resolve })
                wake = null
            }
        },

        end(): void {
            over = true
            wake?.()
        },
    }
}

export type OutboxT = ReturnType<typeof Outbox>
