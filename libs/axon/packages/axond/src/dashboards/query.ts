import { VITALS, vital, type VitalName } from "../vitals/catalogue"
import type { Point } from "../vitals/series"
import type { Event } from "../events/events"
import type { Commit } from "./git"

/**
 * The one question every panel asks: what, over what span, bucketed how,
 * split by what. Small on purpose: a panel is a kind and one of these, so a
 * person or an agent can write one by hand.
 *
 *   { source: "vital:coverage", range: "90d" }               a line
 *   { source: "vital:debt", group: "area" }                 a bar per area
 *   { source: "event:deploy", range: "1y", by: "month" }     deploys a month
 *   { source: "runs", group: "status", by: "day" }           runs, stacked
 *   { source: "git:commits", group: "author" }               commits, by who
 *
 * `scope` narrows it to one folder (`apps/game`): its vitals, its parts, the
 * commits that touched it. The page sets it; a file usually doesn't.
 */
export type Query = {
    /** `vital:<name>`, `event:<kind>`, `git:commits`, `runs` or `controls`. */
    source: string
    range?: Range
    by?: Bucket
    group?: Group
    /** Event kinds drawn as markers on a time chart: `["deploy"]`. */
    marks?: string[]
    /** One folder, from the workspace root: only what's under it. */
    scope?: string
}

export const RANGES = ["7d", "30d", "90d", "1y", "all"] as const
export const BUCKETS = ["day", "week", "month"] as const
export const GROUPS = ["area", "path", "control", "status", "author"] as const
export type Range = (typeof RANGES)[number]
export type Bucket = (typeof BUCKETS)[number]
export type Group = (typeof GROUPS)[number]

export type Series = { name: string; values: (number | null)[] }
export type Mark = { at: string; kind: string; label: string }
/** How to read the numbers: their unit, and which way is better (null: neither). */
export type Scale = { unit: string; good: "up" | "down" | null }

/** What a query gives back, by shape: over time, by category, or rows. */
export type Result =
    | { shape: "time"; buckets: string[]; series: Series[]; marks: Mark[]; scale: Scale }
    | { shape: "category"; categories: string[]; series: Series[]; scale: Scale }
    | { shape: "table"; columns: string[]; rows: (string | number | null)[][] }

/** What a query reads: everything the workspace keeps, already loaded. */
export type Sources = {
    vitals: (name: VitalName) => Point[]
    events: (kind: string) => Event[]
    runs: { at: string; control: string; status: string }[]
    controls: { name: string; status: string; said: string; next: number | null; at: string | null }[]
    areas: string[]
    commits: (since: number, scope?: string) => Commit[]
}

type Read<T> = { ok: true; value: T } | { ok: false; reason: string }

const DAY = 24 * 3600_000
const SPAN: Record<Range, number | null> = { "7d": 7 * DAY, "30d": 30 * DAY, "90d": 90 * DAY, "1y": 365 * DAY, all: null }
/** The bucket a range reads best in, when the query doesn't say. */
const NATURAL: Record<Range, Bucket> = { "7d": "day", "30d": "day", "90d": "week", "1y": "month", all: "month" }

export const query = {
    /** A query from a file or the page, checked into its strict shape; every refusal names the field. */
    check(value: unknown): Read<Query> {
        if (typeof value !== "object" || value === null) return { ok: false, reason: "a query is an object with a source" }
        const q = value as Record<string, unknown>
        if (typeof q.source !== "string" || !/^(vital:[a-z]+|event:[a-z][a-z0-9-]*|git:commits|runs|controls)$/.test(q.source)) {
            return { ok: false, reason: `source must be vital:<name>, event:<kind>, git:commits, runs or controls, got ${JSON.stringify(q.source)}` }
        }
        if (q.source.startsWith("vital:") && !vital.isName(q.source.slice(6))) return { ok: false, reason: `${q.source}: no such vital` }
        for (const [key, allowed] of [["range", RANGES], ["by", BUCKETS], ["group", GROUPS]] as const) {
            if (q[key] !== undefined && !(allowed as readonly unknown[]).includes(q[key])) return { ok: false, reason: `${key} must be one of ${allowed.join(", ")}` }
        }
        if (q.scope !== undefined && (typeof q.scope !== "string" || q.scope.startsWith("/") || q.scope.split("/").includes(".."))) return { ok: false, reason: "scope is a folder from the workspace root, like apps/game" }
        if (q.marks !== undefined && !(Array.isArray(q.marks) && q.marks.every(mark => typeof mark === "string"))) return { ok: false, reason: "marks is a list of event kinds" }
        for (const key of Object.keys(q)) {
            if (!["source", "range", "by", "group", "marks", "scope"].includes(key)) return { ok: false, reason: `unknown query key "${key}"` }
        }
        return { ok: true, value: q as Query }
    },

    /** Answer a checked query from what the workspace keeps. */
    run(q: Query, sources: Sources, now: number): Result {
        const range = q.range ?? "30d"
        const span = SPAN[range]
        const since = span === null ? earliest(q, sources, now) : now - span
        const by = q.by ?? NATURAL[range]
        const marks = (q.marks ?? []).flatMap(kind => sources.events(kind)).filter(event => Date.parse(event.at) >= since).map(event => ({ at: event.at, kind: event.kind, label: event.label }))
        const buckets = bucketsOf(since, now, by)

        if (q.source === "controls") {
            return { shape: "table", columns: ["Control", "Status", "Last report", "Next run"], rows: sources.controls.map(line => [line.name, line.status, line.said, line.next === null ? null : new Date(line.next).toISOString()]) }
        }

        if (q.source.startsWith("vital:")) {
            const name = q.source.slice(6) as VitalName
            const def = VITALS[name]
            const scale = { unit: def.unit, good: def.good }
            const scope = q.scope?.replace(/\/$/, "") || null
            // Scoped, a point is its paths under the scope, and its value the scope's own.
            const points = sources.vitals(name).filter(point => Date.parse(point.at) >= since).flatMap(point => {
                if (!scope) return [point]
                const by = Object.fromEntries(Object.entries(point.by).filter(([path]) => path === scope || path.startsWith(`${scope}/`)))
                const value = vital.rollup(def, by)[scope]
                return value === undefined ? [] : [{ ...point, by: by, value: value }]
            })
            const latest = points.at(-1)
            if (q.group === "area" || q.group === "path") {
                // A scope's parts are its children, as measured; the repository's are its projects.
                const children = (rolled: Record<string, number>) => Object.keys(rolled).filter(path => path.startsWith(`${scope}/`) && !path.slice(scope!.length + 1).includes("/")).sort()
                const keys = q.group === "area" ? (scope ? children(latest ? vital.rollup(def, latest.by) : {}) : sources.areas) : null
                if (q.by === undefined || q.group === "path") {
                    const rolled = latest ? vital.rollup(def, latest.by) : {}
                    const categories = (keys ?? Object.keys(rolled).sort()).filter(key => rolled[key] !== undefined)
                    return { shape: "category", categories: categories, series: [{ name: def.title, values: categories.map(key => rolled[key] ?? null) }], scale: scale }
                }
                // Each area over time: the heatmap's rows.
                const series = (keys ?? []).map(area => ({ name: area, values: lastIn(buckets, by, points, point => vital.rollup(def, point.by)[area]) }))
                return { shape: "time", buckets: buckets, series: series.filter(each => each.values.some(value => value !== null)), marks: marks, scale: scale }
            }
            return { shape: "time", buckets: buckets, series: [{ name: def.title, values: lastIn(buckets, by, points, point => point.value) }], marks: marks, scale: scale }
        }

        if (q.source.startsWith("event:")) {
            const kind = q.source.slice(6)
            const events = sources.events(kind).filter(event => Date.parse(event.at) >= since)
            return { shape: "time", buckets: buckets, series: [{ name: kind, values: countIn(buckets, by, events.map(event => event.at)) }], marks: marks, scale: { unit: "", good: null } }
        }

        if (q.source === "git:commits") {
            const found = sources.commits(since, q.scope)
            const scale = { unit: "", good: null }
            if (q.group === "author" || q.group === "area") {
                // A commit counts once for each area it touched.
                const keyOf = (commit: Commit): string[] => q.group === "author" ? [commit.author] : [...new Set(commit.files.map(file => areaOf(file, sources.areas, q.scope)))]
                const names = [...new Set(found.flatMap(keyOf))].sort()
                if (q.by === undefined && q.group === "area") {
                    return { shape: "category", categories: names, series: [{ name: "commits", values: names.map(name => found.filter(commit => keyOf(commit).includes(name)).length) }], scale: scale }
                }
                return { shape: "time", buckets: buckets, series: names.map(name => ({ name: name, values: countIn(buckets, by, found.filter(commit => keyOf(commit).includes(name)).map(commit => commit.at)) })), marks: marks, scale: scale }
            }
            return { shape: "time", buckets: buckets, series: [{ name: "commits", values: countIn(buckets, by, found.map(commit => commit.at)) }], marks: marks, scale: scale }
        }

        // runs
        const runs = sources.runs.filter(run => Date.parse(run.at) >= since)
        const scale = { unit: "", good: null }
        if (q.group === "status" || q.group === "control") {
            const key = q.group
            const names = [...new Set(runs.map(run => run[key]))].sort()
            if (q.by === undefined && q.group === "control") {
                return { shape: "category", categories: names, series: [{ name: "runs", values: names.map(name => runs.filter(run => run[key] === name).length) }], scale: scale }
            }
            return { shape: "time", buckets: buckets, series: names.map(name => ({ name: name, values: countIn(buckets, by, runs.filter(run => run[key] === name).map(run => run.at)) })), marks: marks, scale: scale }
        }
        return { shape: "time", buckets: buckets, series: [{ name: "runs", values: countIn(buckets, by, runs.map(run => run.at)) }], marks: marks, scale: scale }
    },
}

/**
 * Which part a file belongs to: the project that holds it, or under a scope
 * the scope's child it's in, or its top-level folder.
 */
function areaOf(file: string, areas: string[], scope?: string): string {
    if (scope) {
        const rest = file.slice(scope.length + 1).split("/")
        return rest.length > 1 ? `${scope}/${rest[0]}` : scope
    }
    return areas.find(area => file === area || file.startsWith(`${area}/`)) ?? file.split("/")[0]!
}

/** For `all`: from the first thing the source holds, or a month back when it holds nothing. */
function earliest(q: Query, sources: Sources, now: number): number {
    const times = q.source.startsWith("vital:") ? sources.vitals(q.source.slice(6) as VitalName).map(point => point.at)
        : q.source.startsWith("event:") ? sources.events(q.source.slice(6)).map(event => event.at)
        : q.source === "git:commits" ? sources.commits(now - 365 * DAY, q.scope).map(commit => commit.at)
        : sources.runs.map(run => run.at)
    return times.length ? Math.min(...times.map(at => Date.parse(at))) : now - 30 * DAY
}

/** The start of the bucket a moment falls in, as a local date: `2026-11-23`. */
export function bucketOf(at: number, by: Bucket): string {
    const day = new Date(at)
    day.setHours(0, 0, 0, 0)
    // Weeks start on Monday; months on the first.
    if (by === "week") day.setDate(day.getDate() - ((day.getDay() + 6) % 7))
    if (by === "month") day.setDate(1)
    const pad = (n: number) => String(n).padStart(2, "0")
    return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`
}

/** Every bucket from `since` to `now`, so an empty day reads as empty, not missing. */
function bucketsOf(since: number, now: number, by: Bucket): string[] {
    const out: string[] = []
    for (let at = since; at <= now + DAY; at += DAY) {
        const key = bucketOf(Math.min(at, now), by)
        if (out.at(-1) !== key) out.push(key)
    }
    return out
}

/** A level's last reading in each bucket; null where nothing was measured. */
function lastIn(buckets: string[], by: Bucket, points: Point[], read: (point: Point) => number | undefined): (number | null)[] {
    const last = new Map<string, number>()
    for (const point of points) {
        const value = read(point)
        if (value !== undefined) last.set(bucketOf(Date.parse(point.at), by), value)
    }
    return buckets.map(bucket => last.get(bucket) ?? null)
}

/** How many happenings fell in each bucket. */
function countIn(buckets: string[], by: Bucket, times: string[]): number[] {
    const counts = new Map<string, number>()
    for (const at of times) {
        const key = bucketOf(Date.parse(at), by)
        counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return buckets.map(bucket => counts.get(bucket) ?? 0)
}
