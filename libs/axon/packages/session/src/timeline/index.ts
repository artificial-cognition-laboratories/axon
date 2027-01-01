// The transcript: a session's log, read as a conversation.
//
// Pure — no I/O, no Node, no renderer — because more than one surface draws it:
// the TUI in a terminal, Fleet in a webview. What a row IS gets decided here,
// once; how it looks is each surface's own.
export { IncrementalTimeline, TimelinePool, type TimelineInput, type TimelineT, type TimelinePoolT } from "./incremental"
export { resolveVerbosity, eventLevel, isVisible, isEntryVisible, isKernelVisible, hasMatchingSessionError, type EventLevel, type ResolvedVerbosity, type Verbosity } from "./visibility"
export {
    applyActivities, attachActivities, emptyActivityIndex, syncActivityIndex,
    coalesceInstalls, coalesceReloads, foldScripts, foldTimeline, foldWork, groupTasks, settlePending, seqOf,
    type ActivityIndex, type ActivityRow, type CookedItem, type DenialRow, type InstallItem, type ReloadItem, type ScriptItem, type TaskItem, type TimelineItem, type ToolCallItem, type WorkGroupItem,
} from "./fold"
export { axonWork, type WorkCall, type WorkSource, type WorkView } from "./work"
export { describe, denialReason, type Description } from "./describe"
