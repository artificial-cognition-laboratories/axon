import type { AxonOutputEvent } from "@arcforge/types"

type Happened = Batch["happened"][number]
type Spoken = "cognet:output:text" | "cognet:output:step" | "cognet:output:step:result"
type Line = { [T in Spoken]: { type: T; data: AxonOutputEvent[T] } }[Spoken]

type Heard = {
    /** The reply being written, if one is. */
    reply: string
    work: Work | undefined
    batches: readonly Batch[]
}

/** To everyone listening, rather than to one. */
const CHANNEL = ""

/** Steps whose answer is a file, which nobody needs read back to them: what was done to it says enough. */
const FILES = new Set(["file:read", "file:write", "file:patch"])

/** What goes in the chat for what was just heard. */
export function spoken(heard: Heard): { reply: string; lines: Line[] } {
    let reply = heard.reply
    const lines: Line[] = []
    const activities = new Map(heard.work?.steps.map(step => [step.id, step.activity]))

    /** The reply is whole: what comes next is something else. */
    function finish(): void {
        if (reply !== "") lines.push({ type: "cognet:output:text", data: { channel: CHANNEL, content: "", chunk: { of: reply, final: true } } })
        reply = ""
    }

    function tell(one: Happened): void {
        if (one.kind === "text") {
            if (reply === "") reply = crypto.randomUUID()
            lines.push({ type: "cognet:output:text", data: { channel: CHANNEL, content: one.text!, chunk: { of: reply } } })
            return
        }
        if (one.kind === "thinking" || one.kind === "usage" || one.kind === "said" || one.kind === "background") return
        finish()
        if (one.kind === "step" && one.activity !== undefined) lines.push(step(one))
        if (one.kind === "result" && activities.get(one.step!)) lines.push(result(one, activities.get(one.step!)!))
        if (one.kind !== "ended") return
        for (const id of heard.work?.stopped ?? []) if (activities.get(id)) lines.push({ type: "cognet:output:step:result", data: { channel: CHANNEL, for: id, ok: false, content: "", error: { kind: "interrupt", message: "Stopped before it finished" } } })
    }

    for (const batch of heard.batches) {
        for (const one of batch.happened) tell(one)
        if (batch.gone) tell({ kind: "ended" })
    }
    return { reply: reply, lines: lines }
}

function step(one: Happened): Line {
    // The model's side tells activities in the vocabulary they are recorded in: this is where the contract's strings become it.
    const did = { activity: one.activity, data: JSON.parse(one.data!) } as Pick<AxonOutputEvent["cognet:output:step"], "activity" | "data">
    return { type: "cognet:output:step", data: { channel: CHANNEL, id: one.step!, tool: one.tool!, ...did, ...(one.within !== undefined ? { within: one.within } : {}) } as AxonOutputEvent["cognet:output:step"] }
}

function result(one: Happened, activity: string): Line {
    const said = one.text ?? ""
    return { type: "cognet:output:step:result", data: {
        channel: CHANNEL,
        for: one.step!,
        ok: one.ok!,
        content: FILES.has(activity) || !one.ok ? "" : said,
        ...(one.ok ? {} : { error: { kind: "exception", message: said } }),
    } }
}
