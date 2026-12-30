import type { AxonEngineContent, AxonEngineMessage, ConverseEntry } from "@arcforge/types"

/** The most of one result a model is shown: enough to work from, and never most of what it can hold. */
const RESULT = 30_000

/** A reply that asked for code to be run by calling for it: as its provider needs it back, and the step each call became. */
export type Called = { replay: unknown; calls: ReadonlyArray<{ id: string; name: string; step: string }> }

type RenderOpts = {
    /** Whether the model can be shown pictures. */
    sees: boolean
    /** Replies made by calls, by each step they became. */
    called: ReadonlyMap<string, Called>
    /** How the model asks for code to be run: with a tag, or by a call. What it wrote before is shown to it the same way. */
    runs: "tag" | "call"
}

type Message = Exclude<AxonEngineMessage, { role: "system" }>
type Part = { role: Message["role"]; content: AxonEngineContent }

/**
 * A conversation as messages: what the model wrote is its own, and everything
 * else — the person, what its code gave, what another model did with tools of
 * its own — is told to it. Neighbours from one side are one message, which
 * some providers insist on.
 */
export function rendered(entries: readonly ConverseEntry[], opts: RenderOpts): AxonEngineMessage[] {
    const messages: Array<Omit<Message, "content"> & { content: AxonEngineContent[] }> = []
    const answered = new Map(entries.flatMap(entry => entry.kind === "answer" ? [[entry.step, entry] as const] : []))
    const shown = new Set<Called>()

    function put({ role, content }: Part): void {
        const last = messages.at(-1)
        // A reply in its provider's own form is whole: nothing is added to it.
        if (last?.role !== role || last.replay !== undefined) messages.push({ role: role, content: [content] })
        else if (content.type === "text" && last.content.at(-1)?.type === "text") last.content.push({ type: "text", text: `\n\n${content.text}` })
        else last.content.push(content)
    }

    for (const [at, entry] of entries.entries()) {
        // The words before a call are in the reply that made it.
        const next = entry.kind === "text" ? entries[at + 1] : entry
        const called = next?.kind === "run" || next?.kind === "answer" ? opts.called.get(next.step) : undefined
        if (!called) {
            for (const part of parts(entry, opts)) put(part)
            continue
        }
        if (shown.has(called)) continue
        shown.add(called)
        // Every call is answered straight after it was made, whatever was said meanwhile: a provider takes them no other way.
        messages.push({ role: "assistant", content: [], replay: called.replay })
        messages.push({ role: "user", content: [], results: called.calls.map(({ id, name, step }) => {
            const answer = answered.get(step)
            return { id: id, name: name, ok: answer?.ok ?? false, text: answer ? short(answer.text) : "The turn was stopped before this finished." }
        }) })
    }
    return messages.map(({ content, ...message }) => ({ ...message, content: content.every(one => one.type === "text") ? content.map(one => one.type === "text" ? one.text : "").join("") : content }))
}

function parts(entry: ConverseEntry, opts: RenderOpts): Part[] {
    const told = (text: string): Part => ({ role: "user", content: { type: "text", text: text } })
    const wrote = (text: string): Part => ({ role: "assistant", content: { type: "text", text: text } })
    switch (entry.kind) {
        case "said": return [
            ...(entry.pictures ?? []).map(({ mime, data }): Part => opts.sees
                ? { role: "user", content: { type: "image", ref: { uri: `data:${mime};base64,${data}`, mime: mime } } }
                : told("[a picture, which you cannot see]")),
            ...(entry.text !== "" ? [told(entry.text)] : []),
        ]
        case "text": return entry.text.trim() === "" ? [] : [wrote(entry.text)]
        // Shown a tag, a model that makes calls would start writing tags.
        case "run": return [opts.runs === "tag" ? wrote(`<run>\n${entry.text}\n</run>`) : told(`<earlier-step tool="run">\n${entry.text}\n</earlier-step>`)]
        case "answer": return [told(`<result${entry.ok ? "" : " failed"}>\n${short(entry.text)}\n</result>`)]
        case "step": return [told(`<earlier-step tool="${entry.tool}">\n${short(entry.data ?? "")}\n</earlier-step>`)]
        case "result": return [told(`<earlier-result${entry.ok ? "" : " failed"}>\n${short(entry.text)}\n</earlier-result>`)]
        case "ended": return entry.why === "interrupted" ? [told("[the person stopped you here]")] : []
        case "summary": return [told(`<summary-of-earlier-conversation>\n${entry.text}\n</summary-of-earlier-conversation>`)]
    }
}

/** Its beginning and its end, which is where what matters usually is. */
function short(text: string): string {
    if (text.length <= RESULT) return text
    const half = RESULT / 2
    return `${text.slice(0, half)}\n… ${text.length - RESULT} characters left out …\n${text.slice(-half)}`
}
