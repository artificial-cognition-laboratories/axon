import type { AxonEngineMessage, ConverseEntry } from "@arcforge/types"

/** How full a context may get before it is summed up, and how much of it the newest entries may keep. */
const FULL = 0.8
const KEPT = 0.25

/** For a model nobody knows the size of. Smaller than most: summing up early costs a little, and too late fails the turn. */
const ASSUMED = 64_000

/** Characters to a token, near enough to decide by. */
const TOKEN = 4

/** What a picture costs, whatever its size on disk. */
const PICTURE = 1_500

/** The most of one entry that is shown: see `render`. */
const SHOWN = 30_000

export const SUMMARISE = `Sum up the conversation so far, for yourself: it is about to be replaced by what you write. Keep what you need to go on without the rest — what the person wants and how they want it, what was decided and why, what was found (exact names, paths, numbers), what was done, and what is still open. Leave out pleasantries and dead ends. Write only the summary, as plain notes. Run nothing.`

/** About how many tokens entries take. */
export function weight(entries: readonly ConverseEntry[]): number {
    return entries.reduce((sum, entry) => {
        const text = "text" in entry ? entry.text.length : entry.kind === "step" ? (entry.data?.length ?? 0) : 0
        return sum + Math.ceil(Math.min(text, entry.kind === "said" || entry.kind === "text" || entry.kind === "run" ? text : SHOWN) / TOKEN) + (entry.kind === "said" ? (entry.pictures?.length ?? 0) * PICTURE : 0)
    }, 0)
}

/** Whether a conversation holding `held` tokens should be summed up before the next request. */
export function full(held: number, window: number | undefined): boolean {
    return held > (window ?? ASSUMED) * FULL
}

/**
 * Where to cut: everything before is summed up. The newest entries stay as
 * they are, as many as fit in their share — beginning with something said or
 * written, never with the answer to code that has been cut away. 0 when there
 * is nothing that could go.
 */
export function cut(entries: readonly ConverseEntry[], window: number | undefined): number {
    const room = (window ?? ASSUMED) * KEPT
    let at = entries.length
    let used = 0
    for (let index = entries.length - 1; index > 0; index--) {
        used += weight([entries[index]!])
        if (used > room) break
        if (["said", "text", "run"].includes(entries[index]!.kind)) at = index
    }
    // What was said and has had no reply yet must be answered, not summed up.
    const replied = entries.findLastIndex(entry => entry.kind === "text" || entry.kind === "run")
    const unanswered = entries.findIndex((entry, index) => index > replied && entry.kind === "said")
    if (unanswered > 0) at = Math.min(at, unanswered)
    return at === entries.length ? 0 : at
}

/** The request for a summary: the messages to be summed up, and the ask. */
export function asking(messages: AxonEngineMessage[]): AxonEngineMessage[] {
    const last = messages.at(-1)
    if (last?.role !== "user") return [...messages, { role: "user", content: SUMMARISE }]
    const content = typeof last.content === "string" ? [{ type: "text" as const, text: last.content }] : last.content
    return [...messages.slice(0, -1), { role: "user", content: [...content, { type: "text", text: `\n\n${SUMMARISE}` }] }]
}
