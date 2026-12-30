import type { ConverseEntry, ConversePicture, ConverseSaid } from "@arcforge/types"

/** The most of one step's result that is told: it was another model's to work from. */
const RESULT = 4_000

/**
 * Recount — part of a conversation, told to a model that was not in it: one
 * with a store of its own, which can be spoken to and not given a past. Its
 * pictures come apart, in the order the words name them. Null for nothing.
 */
export function recount(entries: readonly ConverseEntry[]): { text: string; pictures: ConversePicture[] } | null {
    const pictures: ConversePicture[] = []
    const lines = entries.flatMap(entry => line(entry, pictures))
    if (lines.length === 0) return null
    return {
        text: `<earlier-in-this-conversation>\nThis was said before you joined, to another model answering as you. Go on from it as if you had been there; do not mention the change.\n\n${lines.join("\n\n")}\n</earlier-in-this-conversation>`,
        pictures: pictures,
    }
}

function line(entry: ConverseEntry, pictures: ConversePicture[]): string[] {
    switch (entry.kind) {
        case "said": {
            const shown = (entry.pictures ?? []).map(picture => `[earlier picture ${pictures.push(picture)}]`)
            return [`Person: ${[...shown, entry.text].filter(part => part !== "").join(" ")}`]
        }
        case "text": return entry.text.trim() === "" ? [] : [`You: ${entry.text.trim()}`]
        case "run": return [`You ran in the agent:\n${entry.text}`]
        case "step": return [`You used ${entry.tool}: ${short(entry.data ?? "")}`]
        case "answer":
        case "result": return [`${entry.ok ? "It gave" : "It failed with"}: ${short(entry.text)}`]
        case "ended": return entry.why === "interrupted" ? ["[the person stopped you here]"] : []
        case "summary": return [`Before that, in short:\n${entry.text}`]
    }
}

function short(text: string): string {
    return text.length <= RESULT ? text : `${text.slice(0, RESULT)}\n… ${text.length - RESULT} more characters`
}

/**
 * Something said, with whatever the model missed told ahead of it: how one with
 * its own store catches up, in the first message it is sent.
 */
export function caughtUp(said: ConverseSaid, missed: readonly ConverseEntry[]): ConverseSaid {
    const earlier = recount(missed)
    if (earlier === null) return said
    return { ...said, text: [earlier.text, said.text].filter(part => part !== "").join("\n\n"), pictures: [...earlier.pictures, ...said.pictures ?? []] }
}
