import { describe, expect, test } from "bun:test"
import { dashboard } from "../../src/dashboards/dashboard"
import { bucketOf, query, type Sources } from "../../src/dashboards/query"

const DAY = 24 * 3600_000
const now = Date.parse("2026-11-28T12:00:00")
const iso = (daysAgo: number) => new Date(now - daysAgo * DAY).toISOString()

const sources: Sources = {
    vitals: name => name === "coverage"
        ? [{ at: iso(10), control: "c", run: "1", value: 70, by: { "apps/a": 60, "apps/b": 80 } }, { at: iso(2), control: "c", run: "2", value: 74, by: { "apps/a": 70, "apps/b": 78 } }]
        : [],
    events: kind => kind === "deploy" ? [{ at: iso(3), kind: "deploy", label: "v1", by: "me" }, { at: iso(1), kind: "deploy", label: "v2", by: "me" }] : [],
    runs: [{ at: iso(1), control: "lint", status: "finished" }, { at: iso(1), control: "lint", status: "failed" }, { at: iso(40), control: "lint", status: "finished" }],
    controls: [{ name: "lint", status: "holds", said: "clean", next: null, at: null }],
    areas: ["apps/a", "apps/b"],
    commits: (_since, scope) => [
        { at: iso(1), author: "cody", files: ["apps/a/x.ts", "apps/b/y.ts"] },
        { at: iso(2), author: "claude", files: ["apps/a/z.ts"] },
    ].filter(commit => !scope || commit.files.some(file => file.startsWith(`${scope}/`))),
}

describe("queries", () => {
    test("a vital over time: its last reading a bucket, null where none, with event marks", () => {
        const result = query.run({ source: "vital:coverage", range: "30d", marks: ["deploy"] }, sources, now)
        if (result.shape !== "time") throw new Error("expected time")
        expect(result.series[0]!.values.filter(value => value !== null)).toEqual([70, 74])
        expect(result.buckets.length).toBeGreaterThanOrEqual(30)
        expect(result.marks.map(mark => mark.label)).toEqual(["v1", "v2"])
        expect(result.scale).toEqual({ unit: "%", good: "up" })
    })

    test("by area: latest a category, or each area over time", () => {
        expect(query.run({ source: "vital:coverage", group: "area" }, sources, now)).toMatchObject({ shape: "category", categories: ["apps/a", "apps/b"], series: [{ values: [70, 78] }] })
        const over = query.run({ source: "vital:coverage", group: "area", by: "week", range: "30d" }, sources, now)
        expect(over.shape === "time" && over.series.map(each => each.name)).toEqual(["apps/a", "apps/b"])
    })

    test("events and runs are counted, runs split by status", () => {
        const deploys = query.run({ source: "event:deploy", range: "7d" }, sources, now)
        expect(deploys.shape === "time" && deploys.series[0]!.values.reduce((a, b) => a! + b!, 0)).toBe(2)
        const runs = query.run({ source: "runs", range: "7d", group: "status" }, sources, now)
        expect(runs.shape === "time" && runs.series.map(each => each.name)).toEqual(["failed", "finished"])
    })

    test("scoped to a folder: its own value, its children as areas", () => {
        const scoped = { ...sources, vitals: () => [{ at: iso(2), control: "c", run: "1", value: 70, by: { "apps/a/x": 60, "apps/a/y": 80, "apps/b": 90 } }] }
        const over = query.run({ source: "vital:coverage", range: "7d", scope: "apps/a" }, scoped, now)
        expect(over.shape === "time" && over.series[0]!.values.filter(value => value !== null)).toEqual([70])
        expect(query.run({ source: "vital:coverage", group: "area", scope: "apps/a" }, scoped, now)).toMatchObject({ categories: ["apps/a/x", "apps/a/y"] })
    })

    test("commits, by author and by the areas they touched", () => {
        const byAuthor = query.run({ source: "git:commits", range: "7d", group: "author" }, sources, now)
        expect(byAuthor.shape === "time" && byAuthor.series.map(each => each.name)).toEqual(["claude", "cody"])
        expect(query.run({ source: "git:commits", range: "7d", group: "area" }, sources, now)).toMatchObject({ shape: "category", categories: ["apps/a", "apps/b"], series: [{ values: [2, 1] }] })
    })

    test("weeks start on Monday", () => {
        expect(bucketOf(Date.parse("2026-11-28T12:00:00"), "week")).toBe("2026-11-23")
        expect(bucketOf(Date.parse("2026-11-28T12:00:00"), "month")).toBe("2026-11-01")
    })

    test("a query that can't be answered is refused, naming the field", () => {
        expect(query.check({ source: "vital:mood" })).toMatchObject({ ok: false, reason: "vital:mood: no such vital" })
        expect(query.check({ source: "runs", range: "2d" })).toMatchObject({ ok: false, reason: expect.stringContaining("range must be") })
        expect(query.check({ source: "runs", colour: "red" })).toMatchObject({ ok: false, reason: 'unknown query key "colour"' })
    })
})

describe("dashboards", () => {
    test("the starters are valid dashboards", () => {
        expect(dashboard.starters().map(each => dashboard.check(each.dashboard).ok)).toEqual([true, true, true])
    })

    test("a panel off the grid or with a bad query is refused by name", () => {
        const panel = { id: "a", title: "A", kind: "line", query: { source: "runs" }, at: { x: 10, y: 0, w: 4, h: 2 } }
        expect(dashboard.check({ title: "t", panels: [panel] })).toMatchObject({ ok: false, reason: expect.stringContaining('panel "a": at must be') })
        expect(dashboard.check({ title: "t", panels: [{ ...panel, at: { x: 0, y: 0, w: 4, h: 2 }, kind: "pie" }] })).toMatchObject({ ok: false, reason: expect.stringContaining("kind must be") })
    })
})
