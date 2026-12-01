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
    /** What `axon control <route>` takes: the path under the control folder, no `.vue`; `index` names its folder. */
    route: string
    meta: ControlMeta
}

export type InvalidControl = { id: string; path: string; reason: string }

/** How `axon control <ref>` found its control, or why it found none. */
export type Routed = { ok: true; control: Control } | { ok: false; reason: string }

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

    const routes = new Map<string, string>()
    for (const file of walk(root)) {
        const rel = relative(root, file).replace(/\\/g, "/")
        const path = relative(workspace, file).replace(/\\/g, "/")
        const route = routeOf(rel)
        const id = CONTROL_PREFIX + route.replace(/\//g, ".").toLowerCase()
        if (!/^[a-z0-9._-]+$/.test(id)) {
            invalid.push({ id: id, path: path, reason: "the file's path may hold only letters, digits, '.', '_', '-' and '/'" })
            continue
        }
        // `terrain.vue` and `terrain/index.vue` would be one route and one job.
        const taken = routes.get(id)
        if (taken) {
            invalid.push({ id: id, path: path, reason: `routes to ${route}, as ${taken} already does: rename one` })
            continue
        }
        routes.set(id, path)
        const read = meta.read(readFileSync(file, "utf8"), route)
        if (read.ok) controls.push({ id: id, path: path, route: route, meta: read.meta })
        else invalid.push({ id: id, path: path, reason: read.reason })
    }
    return { controls: controls, invalid: invalid }
}

/**
 * The control a person named: `terrain/plan`, `terrain` (its `index.vue`),
 * the file's path, or the name it declares. File routes come first, so a
 * folder of controls reads like the commands it holds; a folder with no index
 * answers with what's in it, and a name two controls share is refused, never
 * guessed between.
 */
export function routeTo(controls: Control[], ref: string): Routed {
    const wanted = ref.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\.agents\/control\//, "").replace(/\.vue$/, "").replace(/\/+$/, "")
    const byRoute = controls.find(control => control.route === routeOf(`${wanted}.vue`))
    if (byRoute) return { ok: true, control: byRoute }
    const named = controls.filter(control => control.meta.name === wanted)
    if (named.length === 1) return { ok: true, control: named[0]! }
    if (named.length > 1) return { ok: false, reason: `${named.length} controls are named ${wanted} (${named.map(control => control.route).join(", ")}): use the route` }
    const inside = controls.filter(control => control.route.startsWith(`${wanted}/`)).map(control => control.route)
    if (inside.length) return { ok: false, reason: `${wanted} is a folder of controls: ${inside.join(", ")}` }
    return { ok: false, reason: `no readable control routes to ${ref}: \`axon control plan\` lists them` }
}

/** `terrain/plan.vue` → `terrain/plan`; `terrain/index.vue` → `terrain`. A top-level `index.vue` stays `index`. */
function routeOf(rel: string): string {
    const bare = rel.slice(0, -".vue".length)
    return bare.endsWith("/index") ? bare.slice(0, -"/index".length) : bare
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
