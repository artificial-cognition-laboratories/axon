import { join } from "node:path"
import type { Job } from "../jobs/types"
import { MACRO } from "./meta"
import type { Control } from "./scan"
import { shape, STATUSES, type State } from "./shape"
import type { Report, Stored } from "./store"

/**
 * What a control's template can read, as `control` in its `<script setup>`
 * and template. Live at render time, which is just before the run: the
 * last few runs are how a loop knows what it did yesterday without keeping
 * its own notes.
 */
export type ControlScope = {
    name: string
    path: string
    workspace: string
    /** The job's ref, for `axon job <ref>`. */
    job: string
    runs: { at: string; status: string; summary: string | null }[]
    /** What the last run left; a field never set is absent. */
    state: State
    /** The last run's word on its set point, or null before the first. */
    report: Report | null
}

/** How many past runs a template is shown. */
const RECENT = 5

/** vstr carries the Vue toolchain; loaded on the first run, never at boot. */
let vstrModule: Promise<typeof import("@arcforge/vstr")> | null = null

/**
 * The control's template rendered to markdown, with the closing every run
 * shares.
 *
 * The closing is added here rather than trusted to each file, so every loop
 * ends the same way and a status page can read them all alike.
 */
export async function render(input: { control: Control; job: Job; workspace: string; stored: Stored; cli: string }): Promise<string> {
    const { control, job, workspace, stored } = input
    vstrModule ??= import("@arcforge/vstr")
    const { vstr } = await vstrModule
    const scope: ControlScope = {
        name: control.meta.name,
        path: control.path,
        workspace: workspace,
        job: job.ref,
        runs: job.runs.slice(0, -1).slice(-RECENT).map(run => ({ at: run.claimedAt, status: run.status, summary: run.summary })),
        state: stored.state,
        report: stored.report,
    }
    const body = await vstr(join(workspace, control.path), { context: { control: scope, [MACRO]: declared } }).render({})
    return `${body.trim()}\n\n${closing(control, `${input.cli} control`, flagOf(job, control))}`
}

/**
 * The axon runtime's agent has no environment of ours, so its commands
 * name the run; claude's inherit AXON_CONTROL and AXON_RUN and stay short.
 */
function flagOf(job: Job, control: Control): string {
    return control.meta.runtime === "axon" && job.run ? ` --run ${job.id}:${job.run.id}` : ""
}

/**
 * The declaration, a no-op when rendering: the daemon has already read it as
 * syntax (see meta.ts), and a template's script runs only to render.
 */
function declared(_meta: unknown): void {}

/**
 * How every run ends, added here rather than trusted to each file, so every
 * loop reports alike and today.md can read them all.
 */
function closing(control: Control, command: string, flag: string): string {
    const fields = Object.keys(control.meta.state)
    const lines = [
        "---",
        "",
        "You are one run of a control loop, started on a schedule with no one watching.",
        `You have ${duration(control.meta.timeout)} before the run is stopped: plan the work to fit, and report before then.`,
        "",
    ]
    if (fields.length) {
        lines.push(
            `This control keeps state (${shape.describe(control.meta.state)}). Before you finish, set every field:`,
            "",
            `    ${command} set${flag} ${fields.map(key => `${key}=…`).join(" ")}`,
            "",
            "Lists take commas (`a,b`) or JSON. A wrong value is refused with the reason: fix it and run the command again.",
            "",
        )
    }
    if (control.meta.vitals.length) {
        lines.push(
            `This control measures ${control.meta.vitals.join(", ")}. Write each before you report, the whole workspace's value first,`,
            "then the same number for any paths you measured (relative to the workspace root, files or folders):",
            "",
            ...control.meta.vitals.map(name => `    ${command.replace(/ control$/, "")} vital${flag} ${name} <value> [path=value …]`),
            "",
        )
    }
    lines.push(
        `Then report whether the set point holds, with one line a person reads on today.md (status: ${STATUSES.join(", ")}):`,
        "",
        `    ${command} report${flag} holds "Typecheck clean, 0 errors"`,
        "",
        "A run that ends without reporting is recorded as failed.",
        "",
        "After reporting, end with your account of this session: a paragraph or two, in the first person, plain prose.",
        "What you did, what went smoothly, what's broken or left undone and why, and anything that needs a person.",
        "It goes into the repo's AGENTS.md as this control's latest word, read by every agent working there:",
        "write it for them, and lead with what they'd need to know.",
    )
    return lines.join("\n")
}

/** `5 hours`, `90 minutes`: the timeout as a person says it, so it can't be read as seconds. */
function duration(minutes: number): string {
    if (minutes % 60 === 0) return minutes === 60 ? "1 hour" : `${minutes / 60} hours`
    return `${minutes} minutes`
}
