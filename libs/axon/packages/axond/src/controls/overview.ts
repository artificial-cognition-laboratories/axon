import { existsSync, readdirSync } from "node:fs"
import { basename, join } from "node:path"
import { nextRun } from "../schedule/cron"
import { VITAL_NAMES, VITALS, type VitalDef, type VitalName, type VitalView } from "../vitals/index"
import type { Control, Scanned } from "./scan"
import { rowOf, type Entry } from "./today"

/** One control as the repo view lists it. */
export type ControlLine = {
    id: string
    name: string
    path: string
    enabled: boolean
    cron: string
    /** Epoch ms of the next run, or null when off or never. */
    next: number | null
    status: string
    said: string
    at: string | null
    needs: boolean
    /** Its last runs, oldest first. */
    runs: { status: string; at: string }[]
}

/** One vital in the catalogue, measured or not: an empty tile says what to add. */
export type VitalTile = { name: VitalName; def: VitalDef; value: number | null; at: string | null; control: string | null; trend: { at: string; value: number }[] }

/** A part of the repository: a project in a monorepo, or a top-level folder. */
export type Area = { path: string; values: Partial<Record<VitalName, { value: number; heat: number }>> }

export type Overview = {
    workspace: string
    name: string
    controls: ControlLine[]
    invalid: Scanned["invalid"]
    vitals: VitalTile[]
    areas: Area[]
    /** Every control run in the last 30 days, oldest first. */
    activity: { at: string; control: string; status: string }[]
}

/** How many runs a control's strip shows. */
const STRIP = 10
const MONTH = 30 * 24 * 3600_000

/**
 * The repository at a glance, in one read: what the repo view draws.
 *
 * Built from what's already kept (the control files, their jobs and state,
 * the vitals' series), so the view and today.md can never disagree.
 */
export function overview(input: { workspace: string; entries: (Entry & { control: Control })[]; scanned: Scanned; vitals: VitalView[]; now: number }): Overview {
    const measured = new Map(input.vitals.map(view => [view.name, view]))
    const since = input.now - MONTH
    return {
        workspace: input.workspace,
        name: basename(input.workspace),
        controls: input.entries.map(entry => {
            const row = rowOf(entry)
            const meta = entry.control.meta
            return {
                id: entry.control.id,
                name: entry.name,
                path: entry.path,
                enabled: meta.enabled,
                cron: meta.cron,
                next: meta.enabled ? nextRun(meta.cron, input.now) : null,
                status: row.status,
                said: row.said,
                at: row.at,
                needs: row.needs,
                runs: (entry.job?.runs ?? []).slice(-STRIP).map(run => ({ status: run.status, at: run.finishedAt ?? run.claimedAt })),
            }
        }),
        invalid: input.scanned.invalid,
        vitals: VITAL_NAMES.map(name => {
            const view = measured.get(name)
            return { name: name, def: VITALS[name], value: view?.latest?.value ?? null, at: view?.latest?.at ?? null, control: view?.latest?.control ?? null, trend: view?.trend ?? [] }
        }),
        areas: areasOf(input.workspace).map(path => ({
            path: path,
            values: Object.fromEntries(input.vitals.flatMap(view => {
                const value = view.paths[path]
                const heat = view.heat[path]
                return value === undefined || heat === undefined ? [] : [[view.name, { value: value, heat: heat }]]
            })),
        })),
        activity: input.entries
            .flatMap(entry => (entry.job?.runs ?? []).map(run => ({ at: run.finishedAt ?? run.claimedAt, control: entry.name, status: run.status })))
            .filter(run => Date.parse(run.at) >= since)
            .sort((a, b) => a.at.localeCompare(b.at)),
    }
}

/** What marks a folder as a project of its own. */
const PROJECT = ["package.json", "Cargo.toml", "go.mod", "pyproject.toml", "CMakeLists.txt"]
/** Folders that are never a part a person looks at. */
const SKIP = new Set(["node_modules", "dist", "build", "target", "vendor"])

/**
 * The repository's parts: its projects (folders up to three deep with a
 * project file of their own), and each top-level folder that holds none.
 * Read from the tree, so a monorepo needs no configuration to be seen as one.
 */
export function areasOf(workspace: string): string[] {
    const out: string[] = []
    const visit = (path: string, depth: number): boolean => {
        let found = false
        for (const name of folders(join(workspace, path))) {
            const child = path ? `${path}/${name}` : name
            if (PROJECT.some(file => existsSync(join(workspace, child, file)))) {
                out.push(child)
                found = true
            } else if (depth < 3 && visit(child, depth + 1)) found = true
            else if (depth === 1) out.push(child)
        }
        return found
    }
    // A root that is itself a project is still read for its parts; the root
    // project's own files are the whole repository's row.
    visit("", 1)
    return out.sort()
}

function folders(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && !entry.name.startsWith(".") && !SKIP.has(entry.name))
        .map(entry => entry.name)
}

