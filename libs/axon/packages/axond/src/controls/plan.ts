import type { Job } from "../jobs/types"
import { CONTROL_PREFIX, type Control, type InvalidControl, type Scanned } from "./scan"

/**
 * One thing the reconciler would do to make the jobs match the folder.
 *
 * `fields` names what differs, so a plan reads as a diff ("cron: 0 2 * * *
 * → 0 3 * * *") and not just a verb.
 */
export type Change =
    | { kind: "create"; control: Control }
    | { kind: "update"; control: Control; job: string; fields: FieldChange[] }
    | { kind: "pause"; control: Control; job: string }
    | { kind: "resume"; control: Control; job: string }
    /** The file is gone: paused, never deleted, because the runs are the record. */
    | { kind: "retire"; job: string; title: string }
    /** The file can't be read: its job is held paused until it can. */
    | { kind: "hold"; invalid: InvalidControl; job: string | null }
    | { kind: "keep"; control: Control; job: string }

export type FieldChange = { field: "title" | "brief" | "cron"; from: string; to: string }

export type Plan = {
    workspace: string
    changes: Change[]
    /** Whether anything would be written; `keep` and an already-held file write nothing. */
    pending: boolean
    /** Each control job's latest run, by job id, so a plan doubles as an overview. */
    last: Record<string, LastRun>
    /** How long each step took in the daemon, for the steps a surface shows. */
    ms: { scan: number; plan: number; apply?: number }
}

export type LastRun = { status: string; at: string; summary: string | null; reason: string | null }

/** What the job of a control says, derived from the file every time. */
export function briefOf(control: Control): string {
    const said = control.meta.description ? `${control.meta.description}\n\n` : ""
    return `${said}Control: ${control.path} (runtime: ${control.meta.runtime}). The instruction is that file's template, rendered at run time.`
}

/**
 * The difference between the folder (desired) and the workspace's jobs
 * (actual), as a list of changes.
 *
 * Only jobs whose id carries the control prefix are considered: a job a person
 * made by hand is never planned against, so reconciling can't touch it.
 */
export function plan(workspace: string, scanned: Scanned, jobs: readonly Job[]): Plan {
    const owned = new Map(jobs.filter(job => job.id.startsWith(CONTROL_PREFIX)).map(job => [job.id, job]))
    const changes: Change[] = []

    for (const control of scanned.controls) {
        const job = owned.get(control.id)
        owned.delete(control.id)
        if (!job) {
            changes.push({ kind: "create", control: control })
            continue
        }
        const fields = differences(control, job)
        if (fields.length) changes.push({ kind: "update", control: control, job: job.id, fields: fields })
        const paused = job.schedule?.paused ?? false
        if (control.meta.enabled && paused) changes.push({ kind: "resume", control: control, job: job.id })
        else if (!control.meta.enabled && !paused) changes.push({ kind: "pause", control: control, job: job.id })
        else if (!fields.length) changes.push({ kind: "keep", control: control, job: job.id })
    }

    for (const invalid of scanned.invalid) {
        const job = owned.get(invalid.id) ?? null
        owned.delete(invalid.id)
        changes.push({ kind: "hold", invalid: invalid, job: job && !(job.schedule?.paused ?? false) ? job.id : null })
    }

    for (const job of owned.values()) {
        if (job.schedule && !job.schedule.paused) changes.push({ kind: "retire", job: job.id, title: job.title })
    }

    const pending = changes.some(change => change.kind !== "keep" && !(change.kind === "hold" && change.job === null))
    const last: Record<string, LastRun> = {}
    for (const job of jobs) {
        const run = job.run
        if (!job.id.startsWith(CONTROL_PREFIX) || run === null) continue
        last[job.id] = { status: run.status, at: run.finishedAt ?? run.startedAt ?? run.claimedAt, summary: run.summary, reason: run.reason }
    }
    return { workspace: workspace, changes: changes, pending: pending, last: last, ms: { scan: 0, plan: 0 } }
}

function differences(control: Control, job: Job): FieldChange[] {
    const fields: FieldChange[] = []
    if (job.title !== control.meta.name) fields.push({ field: "title", from: job.title, to: control.meta.name })
    const brief = briefOf(control)
    if (job.brief !== brief) fields.push({ field: "brief", from: job.brief, to: brief })
    const cron = job.schedule?.every ?? "none"
    if (cron !== control.meta.cron) fields.push({ field: "cron", from: cron, to: control.meta.cron })
    return fields
}
