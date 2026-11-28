import { existsSync } from "node:fs"
import { isAbsolute, join, normalize } from "node:path"
import { VITAL_NAMES, VITALS, vital, type VitalDef, type VitalName } from "./catalogue"
import { series, type Point } from "./series"

/** A vital as a view reads it: its definition, the latest point, rolled up, and its trend. */
export type VitalView = {
    name: VitalName
    def: VitalDef
    latest: Point | null
    /** Every path and every folder above them, with its value. */
    paths: Record<string, number>
    /** Each of those paths' heat, 0 cool to 1 hot, by the vital's scale. */
    heat: Record<string, number>
    /** The whole workspace's value over time, oldest first. */
    trend: { at: string; value: number }[]
}

type Read<T> = { ok: true; value: T } | { ok: false; reason: string }

/** How many past points a view's trend carries. */
const TREND = 60

/**
 * Vitals: a workspace's standard measurements, written by its controls'
 * runs and read by every view (today.md, Fleet's tree, reports).
 *
 * It checks a measurement and keeps it; who may write is the caller's to
 * decide (a control's own run, see controls/ledger).
 */
export function Vitals() {
    return {
        /**
         * A measurement, as an agent types it: `coverage 71.4 apps/x=68`.
         * Each refusal names what's wrong and what was expected.
         */
        parse(workspace: string, name: string, value: string, pairs: string[]): Read<{ name: VitalName; value: number; by: Record<string, number> }> {
            if (!vital.isName(name)) return { ok: false, reason: `"${name}" isn't a vital (known: ${VITAL_NAMES.join(", ")})` }
            const def = VITALS[name]
            const total = numberIn(def, value)
            if (typeof total === "string") return { ok: false, reason: `${name}: ${total}` }
            const by: Record<string, number> = {}
            for (const pair of pairs) {
                const at = pair.lastIndexOf("=")
                if (at <= 0) return { ok: false, reason: `"${pair}" isn't path=value` }
                const path = normalize(pair.slice(0, at)).replace(/\\/g, "/").replace(/\/$/, "")
                if (isAbsolute(path) || path.startsWith("..")) return { ok: false, reason: `${path}: paths are relative to the workspace root` }
                // A path that isn't there can't be drawn, and is almost always a typo.
                if (!existsSync(join(workspace, path))) return { ok: false, reason: `${path}: no such file or folder in the workspace` }
                const each = numberIn(def, pair.slice(at + 1))
                if (typeof each === "string") return { ok: false, reason: `${path}: ${each}` }
                by[path] = each
            }
            return { ok: true, value: { name: name, value: total, by: by } }
        },

        record(workspace: string, name: VitalName, point: Point): void {
            series.append(workspace, name, point)
        },

        /** The last point a run wrote for a vital, or null. */
        latest(workspace: string, name: VitalName): Point | null {
            return series.read(workspace, name).at(-1) ?? null
        },

        /** Every vital this workspace has measured. */
        list(workspace: string): VitalView[] {
            return VITAL_NAMES.flatMap(name => {
                const points = series.read(workspace, name)
                const latest = points.at(-1) ?? null
                if (!latest) return []
                const def = VITALS[name]
                const paths = vital.rollup(def, latest.by)
                return [{ name: name, def: def, latest: latest, paths: paths, heat: vital.heat(def, paths), trend: points.slice(-TREND).map(point => ({ at: point.at, value: point.value })) }]
            })
        },
    }
}

export type VitalsT = ReturnType<typeof Vitals>

function numberIn(def: VitalDef, raw: string): number | string {
    const value = Number(raw)
    if (raw.trim() === "" || !Number.isFinite(value)) return `expected a number, got "${raw}"`
    if (value < def.min) return `must be at least ${def.min}, got ${value}`
    if (def.max !== null && value > def.max) return `must be at most ${def.max}, got ${value}`
    return value
}
