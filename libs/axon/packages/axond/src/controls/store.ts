import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { carried, local } from "../local"
import { CONTROL_PREFIX } from "./scan"
import type { State, Status } from "./shape"


/**
 * What a control last left: its state, and its last report.
 *
 * The current value only; the job log holds every run, and each report is
 * written to the run too, so history is the log's and this is the readout.
 */
export type Stored = {
    state: State
    report: Report | null
}

export type Report = { status: Status; headline: string; run: string; at: string }

/**
 * Store: each control's state as `.axon/state/<path>.json`, the machine's
 * record; what a person reads is today.md, rendered from it.
 */
export const store = {
    read(workspace: string, id: string): Stored {
        const path = pathOf(workspace, id)
        if (!existsSync(path)) return { state: {}, report: null }
        const value = JSON.parse(readFileSync(path, "utf8")) as Partial<Stored>
        return { state: value.state ?? {}, report: value.report ?? null }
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
