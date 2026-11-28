import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { local } from "../local"
import { VITALS, type VitalName } from "../vitals/catalogue"
import { BUCKETS, GROUPS, RANGES, query } from "./query"
import { COLUMNS, KINDS, type Dashboard, type Kind, type Panel } from "./shape"

export const DASHBOARD_DIR = join(".agents", "dashboards")
/** The one file at a repository's root that opens its dashboards; it holds their tab order. */
export const ENTRY = "dashboard.axon"


type Read<T> = { ok: true; value: T } | { ok: false; reason: string }

export const dashboard = {
    names(workspace: string): string[] {
        const dir = join(workspace, DASHBOARD_DIR)
        if (!existsSync(dir)) return []
        return readdirSync(dir).filter(name => name.endsWith(".json")).map(name => name.slice(0, -".json".length)).sort()
    },

    /** A dashboard file, checked; a refusal names the panel and field. */
    read(workspace: string, name: string): Read<Dashboard> | null {
        const path = join(workspace, DASHBOARD_DIR, `${name}.json`)
        if (!existsSync(path)) return null
        let value: unknown
        try {
            value = JSON.parse(readFileSync(path, "utf8"))
        } catch (cause) {
            return { ok: false, reason: `${name}.json isn't JSON: ${cause instanceof Error ? cause.message : String(cause)}` }
        }
        return dashboard.check(value)
    },

    check(value: unknown): Read<Dashboard> {
        if (typeof value !== "object" || value === null) return { ok: false, reason: "a dashboard is an object with a title and panels" }
        const d = value as Record<string, unknown>
        if (typeof d.title !== "string") return { ok: false, reason: "title must be a string" }
        if (!Array.isArray(d.panels)) return { ok: false, reason: "panels must be a list" }
        const panels: Panel[] = []
        const ids = new Set<string>()
        for (const [i, raw] of d.panels.entries()) {
            const p = raw as Record<string, unknown>
            const where = `panel ${typeof p?.id === "string" ? `"${p.id}"` : i + 1}`
            if (typeof p !== "object" || p === null) return { ok: false, reason: `${where} must be an object` }
            if (typeof p.id !== "string" || p.id === "") return { ok: false, reason: `${where}: id must be a non-empty string` }
            if (ids.has(p.id)) return { ok: false, reason: `${where}: id is used twice` }
            ids.add(p.id)
            if (typeof p.title !== "string") return { ok: false, reason: `${where}: title must be a string` }
            if (typeof p.kind !== "string" || !(KINDS as readonly string[]).includes(p.kind)) return { ok: false, reason: `${where}: kind must be one of ${KINDS.join(", ")}` }
            const q = query.check(p.query)
            if (!q.ok) return { ok: false, reason: `${where}: ${q.reason}` }
            const at = p.at as Record<string, unknown> | undefined
            const cell = (key: string) => typeof at?.[key] === "number" && Number.isInteger(at[key]) && (at[key] as number) >= 0
            if (!at || !["x", "y", "w", "h"].every(cell) || (at.w as number) < 1 || (at.h as number) < 1 || (at.x as number) + (at.w as number) > COLUMNS) {
                return { ok: false, reason: `${where}: at must be whole cells { x, y, w ≥ 1, h ≥ 1 } within ${COLUMNS} columns` }
            }
            panels.push({ id: p.id, title: p.title, kind: p.kind as Kind, query: q.value, at: { x: at.x as number, y: at.y as number, w: at.w as number, h: at.h as number } })
        }
        return { ok: true, value: { title: d.title, panels: panels } }
    },

    /** Written as the page and a person both read it: pretty, with the schema an editor checks it by. */
    write(workspace: string, name: string, value: Dashboard): void {
        const dir = join(workspace, DASHBOARD_DIR)
        mkdirSync(dir, { recursive: true })
        writeFileSync(local(workspace, "dashboard.schema.json"), SCHEMA)
        writeFileSync(join(dir, `${name}.json`), `${JSON.stringify({ $schema: "../../.axon/dashboard.schema.json", ...value }, null, 4)}\n`)
    },

    /**
     * A repository's first dashboards, one a tab: the overview a person
     * opens to see the whole repo in a glance, then where its activity and
     * its quality are read in depth. Every vital has a place, measured or
     * not, so the page shows what's there and what's still missing.
     */
    starters(): { name: string; dashboard: Dashboard }[] {
        const p = (id: string, title: string, kind: Kind, query: Panel["query"], x: number, y: number, w: number, h: number): Panel => ({ id: id, title: title, kind: kind, query: query, at: { x: x, y: y, w: w, h: h } })
        const stat = (name: VitalName, x: number, y: number) => p(`stat-${name}`, VITALS[name].title, "stat", { source: `vital:${name}`, range: "30d" }, x, y, 3, 2)
        return [
            {
                name: "overview",
                dashboard: { title: "Overview", panels: [
                    p("commits", "Commits a week", "bar", { source: "git:commits", range: "90d", by: "week", group: "author", marks: ["deploy"] }, 0, 0, 12, 4),
                    stat("coverage", 0, 4), stat("errors", 3, 4), stat("debt", 6, 4), stat("failures", 9, 4),
                    p("coverage", "Coverage", "area", { source: "vital:coverage", range: "90d", by: "day", marks: ["deploy"] }, 0, 6, 8, 4),
                    p("where", "Where the work is", "bar", { source: "git:commits", range: "30d", group: "area" }, 8, 6, 4, 4),
                    p("controls", "Controls", "table", { source: "controls" }, 0, 10, 12, 3),
                ] },
            },
            {
                name: "activity",
                dashboard: { title: "Activity", panels: [
                    p("commits-day", "Commits a day", "bar", { source: "git:commits", range: "30d", by: "day", marks: ["deploy"] }, 0, 0, 12, 4),
                    p("areas-time", "Commits by area", "heatmap", { source: "git:commits", range: "90d", by: "week", group: "area" }, 0, 4, 8, 5),
                    p("deploys", "Deploys a week", "bar", { source: "event:deploy", range: "90d", by: "week" }, 8, 4, 4, 5),
                    p("runs", "Control runs", "bar", { source: "runs", range: "30d", by: "day", group: "status" }, 0, 9, 12, 4),
                ] },
            },
            {
                name: "quality",
                dashboard: { title: "Quality", panels: [
                    stat("coverage", 0, 0), stat("errors", 3, 0), stat("debt", 6, 0), stat("duration", 9, 0),
                    p("coverage-areas", "Coverage by area", "heatmap", { source: "vital:coverage", range: "90d", by: "week", group: "area" }, 0, 2, 8, 5),
                    p("coverage-tree", "Coverage across the tree", "treemap", { source: "vital:coverage", group: "path" }, 8, 2, 4, 5),
                    p("errors", "Errors", "line", { source: "vital:errors", range: "90d", by: "day", marks: ["deploy"] }, 0, 7, 6, 4),
                    p("debt-areas", "Debt by area", "bar", { source: "vital:debt", group: "area" }, 6, 7, 6, 4),
                ] },
            },
        ]
    },

    /** The entry file's tab order, or null when the repository has none yet. */
    entry(workspace: string): string[] | null {
        const path = join(workspace, ENTRY)
        if (!existsSync(path)) return null
        const value = JSON.parse(readFileSync(path, "utf8")) as { tabs?: unknown }
        return Array.isArray(value.tabs) ? value.tabs.filter((tab): tab is string => typeof tab === "string") : []
    },

    /** The entry file: one at the repository root, the dashboards it opens on, in tab order. */
    writeEntry(workspace: string, tabs: string[]): void {
        writeFileSync(join(workspace, ENTRY), `${JSON.stringify({ tabs: tabs }, null, 4)}\n`)
    },
}

/** For an editor writing a dashboard by hand: the same rules `check` holds. */
const SCHEMA = JSON.stringify({
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "Axon dashboard",
    type: "object",
    required: ["title", "panels"],
    properties: {
        $schema: { type: "string" },
        title: { type: "string" },
        panels: {
            type: "array",
            items: {
                type: "object",
                required: ["id", "title", "kind", "query", "at"],
                additionalProperties: false,
                properties: {
                    id: { type: "string" },
                    title: { type: "string" },
                    kind: { enum: KINDS },
                    query: {
                        type: "object",
                        required: ["source"],
                        additionalProperties: false,
                        properties: {
                            source: { type: "string", pattern: "^(vital:[a-z]+|event:[a-z][a-z0-9-]*|git:commits|runs|controls)$", description: "vital:<name>, event:<kind>, git:commits, runs or controls" },
                            range: { enum: RANGES },
                            by: { enum: BUCKETS },
                            group: { enum: GROUPS },
                            scope: { type: "string", description: "One folder from the workspace root, like apps/game" },
                            marks: { type: "array", items: { type: "string" }, description: "Event kinds drawn as markers: [\"deploy\"]" },
                        },
                    },
                    at: {
                        type: "object",
                        required: ["x", "y", "w", "h"],
                        properties: { x: { type: "integer", minimum: 0 }, y: { type: "integer", minimum: 0 }, w: { type: "integer", minimum: 1, maximum: COLUMNS }, h: { type: "integer", minimum: 1 } },
                    },
                },
            },
        },
    },
}, null, 2)
