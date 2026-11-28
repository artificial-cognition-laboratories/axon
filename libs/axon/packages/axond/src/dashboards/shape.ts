import type { Query } from "./query"

/**
 * A dashboard: a grid of panels, each a chart kind and a query. A JSON file
 * in the repository (`.agents/dashboards/<name>.json`), so it's shared,
 * versioned, and edited by the page, by a person or by an agent alike.
 */
export const KINDS = ["stat", "line", "area", "bar", "table", "heatmap", "treemap"] as const
export type Kind = (typeof KINDS)[number]

export type Panel = {
    id: string
    title: string
    kind: Kind
    query: Query
    /** Its place on a 12-column grid, in cells. */
    at: { x: number; y: number; w: number; h: number }
}

export type Dashboard = { title: string; panels: Panel[] }

/** The grid's width in columns. */
export const COLUMNS = 12

