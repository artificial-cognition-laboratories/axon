import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { meta, type ControlMeta } from "./meta"

/** Where a workspace keeps its controls, relative to its root. */
export const CONTROL_DIR = join(".agents", "control")

/** The job id prefix that marks a job as a control's. The reconciler touches nothing else. */
export const CONTROL_PREFIX = "control-"

export type Control = {
    /** The job this control keeps: `control-` and its path, `/` as `.`. */
    id: string
    /** Path from the workspace root, the address a person reads. */
    path: string
    meta: ControlMeta
}

export type InvalidControl = { id: string; path: string; reason: string }

export type Scanned = { controls: Control[]; invalid: InvalidControl[] }

/**
 * Every control file in a workspace, read into its declaration.
 *
 * Per file: one file that can't be read is listed with its reason and never
 * hides the rest, because a whole fleet going dark over one typo is the
 * failure a control plane can least afford. A workspace with no control
 * folder has no controls; that is an answer, not an error.
 */
export function scan(workspace: string): Scanned {
    const root = join(workspace, CONTROL_DIR)
    const controls: Control[] = []
    const invalid: InvalidControl[] = []
    if (!existsSync(root)) return { controls: controls, invalid: invalid }

    for (const file of walk(root)) {
        const rel = relative(root, file).replace(/\\/g, "/")
        const path = relative(workspace, file).replace(/\\/g, "/")
        const id = CONTROL_PREFIX + rel.slice(0, -".vue".length).replace(/\//g, ".").toLowerCase()
        if (!/^[a-z0-9._-]+$/.test(id)) {
            invalid.push({ id: id, path: path, reason: "the file's path may hold only letters, digits, '.', '_', '-' and '/'" })
            continue
        }
        const read = meta.read(readFileSync(file, "utf8"), rel.slice(0, -".vue".length))
        if (read.ok) controls.push({ id: id, path: path, meta: read.meta })
        else invalid.push({ id: id, path: path, reason: read.reason })
    }
    return { controls: controls, invalid: invalid }
}

/** Every `.vue` under a folder, sorted, skipping dot-folders (a loop's scratch). */
function walk(dir: string): string[] {
    const out: string[] = []
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name.startsWith(".")) continue
        const full = join(dir, entry.name)
        if (entry.isDirectory()) out.push(...walk(full))
        else if (entry.isFile() && entry.name.endsWith(".vue")) out.push(full)
    }
    return out
}
