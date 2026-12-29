import type { ActivityRow, WorkGroupItem } from "./fold"

export type WorkCall = { id: string; source: string; activities: ActivityRow[]; pending: boolean; interrupted: boolean }

/** A run of tool work as the work card renders it. */
export type WorkView = {
    noun: "script"
    calls: WorkCall[]
    /** The latest actions, shown before the card is expanded. */
    recent: ActivityRow[]
    activityCount: number
    pending: boolean
    narration: string | null
}

export function axonWork(item: WorkGroupItem): WorkView {
    const calls = item.calls.map(call => ({
        id: call.id,
        source: call.call.type === "cognet:action:typescript" ? call.call.data.content : call.call.data.tool,
        activities: call.activities,
        pending: call.result === null && !call.interrupted,
        interrupted: call.interrupted || call.result?.data.error?.kind === "interrupt",
    }))
    return {
        noun: "script",
        calls: calls,
        recent: item.activities,
        activityCount: item.activityCount,
        // A durable child process can outlive the rows on show: the card stays
        // live until that child emits its terminal activity event.
        pending: item.hasPendingActivity || calls.some(call => call.pending),
        narration: item.narration,
    }
}
