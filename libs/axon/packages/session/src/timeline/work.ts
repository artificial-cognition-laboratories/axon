import type { ActivityRow, ToolCallItem, WorkGroupItem } from "./fold"

/** The code a call ran, and what it is written in. */
export type WorkSource = { text: string; lang: "typescript" | "bash" }

export type WorkCall = {
    id: string
    /** Null for a step that ran no code: a file read, a page fetched. */
    source: WorkSource | null
    activities: ActivityRow[]
    pending: boolean
    interrupted: boolean
}

/** A run of tool work as the work card renders it. */
export type WorkView = {
    noun: "script"
    calls: WorkCall[]
    /** The latest actions, shown before the card is expanded. */
    recent: ActivityRow[]
    activityCount: number
    pending: boolean
    /** When the oldest of what is still under way began. Null with nothing under way. */
    since: number | null
    narration: string | null
}

export function axonWork(item: WorkGroupItem): WorkView {
    const calls = item.calls.map(call => ({
        id: call.id,
        source: sourceOf(call.call),
        activities: call.activities,
        pending: call.result === null && !call.interrupted,
        interrupted: call.interrupted || call.result?.data.error?.kind === "interrupt",
    }))
    const open = item.calls.filter(call => (call.result === null && !call.interrupted) || call.activities.some(row => row.phase === "declared"))
    return {
        noun: "script",
        calls: calls,
        recent: item.activities,
        activityCount: item.activityCount,
        // A durable child process can outlive the rows on show: the card stays
        // live until that child emits its terminal activity event.
        pending: item.hasPendingActivity || calls.some(call => call.pending),
        since: open.length > 0 ? Math.min(...open.map(call => call.call.time.ms)) : null,
        narration: item.narration,
    }
}

function sourceOf(call: ToolCallItem["call"]): WorkSource | null {
    if (call.type === "cognet:action:typescript") return { text: call.data.content, lang: "typescript" }
    if (call.data.activity === "proc:exec" && call.data.data.command) return { text: call.data.data.command, lang: "bash" }
    return null
}
