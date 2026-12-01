import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { carried, local } from "../local"
import { CONTROL_PREFIX } from "./scan"
import type { State, Status } from "./shape"


/**
 * What a control last left: its state, its last report, and the few before it.
 *
 * The job log holds every run and its final message; the reports live here,
 * so the week's table can give each run its headline.
 */
export type Stored = {
    state: State
    report: Report | null
    /** The last few reports, newest last: each past run's headline, for the week's table. */
    history: Report[]
}

/** How many reports are kept: a week of nightly runs, with room. */
export const HISTORY = 20

export type Report = { status: Status; headline: string; run: string; at: string }

/**
 * Store: each control's state as `.axon/state/<path>.json`, the machine's
 * record; what a person reads is today.md and AGENTS.md's brief, rendered from it.
 */
export const store = {
    read(workspace: string, id: string): Stored {
        const path = pathOf(workspace, id)
        if (!existsSync(path)) return { state: {}, report: null, history: [] }
        const value = JSON.parse(readFileSync(path, "utf8")) as Partial<Stored>
        // A file from before history was kept still has its last report.
        const report = value.report ?? null
        return { state: value.state ?? {}, report: report, history: value.history ?? (report ? [report] : []) }
    },

    /** Written whole and renamed in, so a reader never sees half a file. */
    write(workspace: string, id: string, stored: Stored): void {
        const path = pathOf(workspace, id)
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(`${path}.tmp`, `${JSON.stringify(stored, null, 2)}\n`)
        renameSync(`${path}.tmp`, path)
    },
}

/** `control-checks.temp-markers` → `.axon/state/checks/temp-markers.json`: the control's own path. */
function pathOf(workspace: string, id: string): string {
    const root = carried(join(workspace, ".agents", "state"), local(workspace, "state"))
    return join(root, `${id.slice(CONTROL_PREFIX.length).replace(/\./g, "/")}.json`)
}
