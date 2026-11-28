/**
 * The vitals: standard measurements of a repository, one shape each.
 *
 * Any control may measure coverage however it likes; what it writes is the
 * same shape in every repository, so every view draws it the same way and a
 * person reads it without learning each loop. A vital is a number for the
 * whole workspace, and optionally the same number by path, which is what
 * lets a view lay it over the file tree.
 */
export type Grade = "good" | "fair" | "poor" | "bad"

export type VitalDef = {
    title: string
    /** Shown after the number: `71.4%`, `3`, `42s`. */
    unit: "%" | "" | "s"
    /** How a folder's value comes from the paths under it. */
    rollup: "mean" | "sum" | "max"
    /** Which way is better, for trends and colour. */
    good: "up" | "down"
    /**
     * The three edges between good, fair, poor and bad. Upward vitals
     * grade good at or above the first; downward ones at or below it.
     */
    bands: readonly [number, number, number]
    min: number
    max: number | null
    /**
     * How a path's heat (0 cool, 1 hot) is found. `target`: graded against
     * the bands, for a vital with a real standard (coverage has a floor).
     * `relative`: against the hottest path at the same depth, for a count
     * with none, where what matters is where it gathers (debt, errors).
     */
    scale: "target" | "relative"
}

export const VITALS = {
    coverage: { title: "Test coverage", unit: "%", rollup: "mean", good: "up", bands: [80, 70, 50], min: 0, max: 100, scale: "target" },
    errors: { title: "Errors", unit: "", rollup: "sum", good: "down", bands: [0, 2, 5], min: 0, max: null, scale: "relative" },
    failures: { title: "Failing checks", unit: "", rollup: "sum", good: "down", bands: [0, 1, 3], min: 0, max: null, scale: "target" },
    debt: { title: "Debt markers", unit: "", rollup: "sum", good: "down", bands: [0, 5, 20], min: 0, max: null, scale: "relative" },
    duration: { title: "Duration", unit: "s", rollup: "max", good: "down", bands: [60, 300, 900], min: 0, max: null, scale: "target" },
} as const satisfies Record<string, VitalDef>

export type VitalName = keyof typeof VITALS
export const VITAL_NAMES = Object.keys(VITALS) as VitalName[]

export const vital = {
    isName(name: string): name is VitalName {
        return name in VITALS
    },

    grade(def: VitalDef, value: number): Grade {
        const [a, b, c] = def.bands
        if (def.good === "up") return value >= a ? "good" : value >= b ? "fair" : value >= c ? "poor" : "bad"
        return value <= a ? "good" : value <= b ? "fair" : value <= c ? "poor" : "bad"
    },

    /** `71.4%`, `3`, `42s`. */
    format(def: VitalDef, value: number): string {
        const shown = Number.isInteger(value) ? String(value) : value.toFixed(1)
        return `${shown}${def.unit}`
    },

    /**
     * Each path's heat, 0 cool to 1 hot, by the vital's scale: one scale for
     * every overlay, so a view maps heat to colour without knowing the vital.
     */
    heat(def: VitalDef, paths: Record<string, number>): Record<string, number> {
        const out: Record<string, number> = {}
        if (def.scale === "target") {
            for (const [path, value] of Object.entries(paths)) out[path] = GRADE_HEAT[vital.grade(def, value)]
            return out
        }
        // Siblings compare with siblings: against the whole tree a folder's
        // sum always outweighs any file in it, and every file reads cold.
        const most = new Map<number, number>()
        const depth = (path: string) => path.split("/").length
        for (const [path, value] of Object.entries(paths)) most.set(depth(path), Math.max(most.get(depth(path)) ?? 0, value))
        for (const [path, value] of Object.entries(paths)) {
            const top = most.get(depth(path)) ?? 0
            const share = top > 0 ? value / top : 0
            out[path] = def.good === "down" ? share : 1 - share
        }
        return out
    },

    /**
     * Every folder above the measured paths, given its value by the vital's
     * rollup, beside the paths themselves: what a tree colours.
     */
    rollup(def: VitalDef, by: Record<string, number>): Record<string, number> {
        const under = new Map<string, number[]>()
        for (const [path, value] of Object.entries(by)) {
            const parts = path.split("/")
            for (let depth = 1; depth <= parts.length; depth++) {
                const at = parts.slice(0, depth).join("/")
                under.set(at, [...(under.get(at) ?? []), value])
            }
        }
        const out: Record<string, number> = {}
        for (const [path, values] of under) out[path] = combine(def.rollup, values)
        // A measured path keeps its own value: a folder measured whole isn't the mean of its parts.
        return { ...out, ...by }
    },
}

/** Where each grade sits on the heat scale. */
const GRADE_HEAT: Record<Grade, number> = { good: 0, fair: 0.4, poor: 0.7, bad: 1 }

function combine(rollup: VitalDef["rollup"], values: number[]): number {
    if (rollup === "sum") return values.reduce((sum, value) => sum + value, 0)
    if (rollup === "max") return Math.max(...values)
    return values.reduce((sum, value) => sum + value, 0) / values.length
}
