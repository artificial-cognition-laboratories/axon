import { describe, expect, test } from "bun:test"
import { DECLARATIONS } from "../../src/controls/frame"
import { KEYS, meta } from "../../src/controls/meta"
import { plan } from "../../src/controls/plan"
import { shape } from "../../src/controls/shape"
import { today } from "../../src/controls/today"
import { VITALS, Vitals, vital } from "../../src/vitals/index"
import type { Control } from "../../src/controls/scan"
import type { Job } from "../../src/jobs/types"

const vue = (fields: string) => `<template><main>hi</main></template>\n<script setup lang="ts">\ndefineControl({ ${fields} })\n</script>`

describe("control metadata", () => {
    test("reads literals and fills defaults", () => {
        const read = meta.read(vue(`cron: "0 2 * * *"`), "ci")
        expect(read).toEqual({ ok: true, meta: { name: "ci", cron: "0 2 * * *", enabled: true, runtime: "axon", description: null, timeout: 360, chrome: false, state: {}, vitals: [] } })
    })

    test("refuses an unknown key, so a typo can't leave a loop on", () => {
        const read = meta.read(vue(`cron: "0 2 * * *", enable: false`), "ci")
        expect(read.ok).toBe(false)
    })

    test("refuses a cron that can't be one", () => {
        expect(meta.read(vue(`cron: "0 0 0 0 0"`), "ci").ok).toBe(false)
    })

    test("never runs the script: a non-literal is refused", () => {
        expect(meta.read(vue(`cron: process.env.CRON`), "ci").ok).toBe(false)
    })

    test("a key given twice is refused", () => {
        expect(meta.read(vue(`cron: "0 2 * * *", enabled: false, enabled: true`), "ci").ok).toBe(false)
    })

    test("chrome is off by default, a boolean, and only for the claude runtime", () => {
        expect(meta.read(vue(`cron: "0 2 * * *", runtime: "claude", chrome: true`), "outreach")).toMatchObject({ ok: true, meta: { chrome: true } })
        expect(meta.read(vue(`cron: "0 2 * * *", runtime: "claude", chrome: "yes"`), "outreach").ok).toBe(false)
        expect(meta.read(vue(`cron: "0 2 * * *", chrome: true`), "outreach").ok).toBe(false)
    })

    test("a runtime outside the table is refused", () => {
        expect(meta.read(vue(`cron: "0 2 * * *", runtime: "gpt"`), "ci").ok).toBe(false)
    })
})

describe("control types", () => {
    test("declare every key the daemon accepts, and no other", () => {
        const declared = [...DECLARATIONS.matchAll(/^\s{8}(\w+)\??:/gm)].map(m => m[1])
        const config = declared.slice(0, declared.indexOf("path") - 1)
        expect(new Set(config)).toEqual(new Set(KEYS))
    })
})

describe("control plan", () => {
    const control = (enabled: boolean): Control => ({
        id: "control-ci",
        path: ".agents/control/ci.vue",
        route: "ci",
        meta: { name: "ci", cron: "0 2 * * *", enabled: enabled, runtime: "claude", description: null, timeout: 360, chrome: false, state: {}, vitals: [] },
    })
    const job = (id: string, paused: boolean): Job => ({ id: id, title: "ci", brief: "", schedule: { every: "0 2 * * *", paused: paused }, run: null } as unknown as Job)

    test("a new file is a create", () => {
        expect(plan("/w", { controls: [control(true)], invalid: [] }, []).changes.map(c => c.kind)).toEqual(["create"])
    })

    test("enabled: false pauses a running schedule", () => {
        const kinds = plan("/w", { controls: [control(false)], invalid: [] }, [job("control-ci", false)]).changes.map(c => c.kind)
        expect(kinds).toContain("pause")
    })

    test("a gone file retires its job, and a hand-made job is never touched", () => {
        const changes = plan("/w", { controls: [], invalid: [] }, [job("control-ci", false), job("by-hand", false)]).changes
        expect(changes).toEqual([{ kind: "retire", job: "control-ci", title: "ci" }])
    })
})

describe("control state", () => {
    const declared = { errors: "number", files: "string[]", clean: "boolean" } as const

    test("is declared in defineControl and checked", () => {
        const read = meta.read(vue(`cron: "0 2 * * *", state: { errors: "number", files: "string[]" }`), "ci")
        expect(read.ok && read.meta.state).toEqual({ errors: "number", files: "string[]" })
        expect(meta.read(vue(`cron: "0 2 * * *", state: { errors: "int" }`), "ci")).toMatchObject({ ok: false, reason: expect.stringContaining("state.errors") })
    })

    test("parses field=value pairs as an agent types them", () => {
        expect(shape.parse(declared, ["errors=3", "files=a.ts,b.ts", "clean=false"])).toEqual({ ok: true, value: { errors: 3, files: ["a.ts", "b.ts"], clean: false } })
        expect(shape.parse(declared, ["files=", "errors=0"])).toEqual({ ok: true, value: { files: [], errors: 0 } })
        expect(shape.parse(declared, ['files=["a,b.ts"]'])).toEqual({ ok: true, value: { files: ["a,b.ts"] } })
    })

    test("refuses what doesn't fit, naming the field", () => {
        expect(shape.parse(declared, ["errors=three"])).toEqual({ ok: false, reason: 'errors: expected number, got "three"' })
        expect(shape.parse(declared, ["warnings=2"])).toMatchObject({ ok: false, reason: expect.stringContaining('"warnings" isn\'t in') })
        expect(shape.parse(declared, ["clean=yes"])).toMatchObject({ ok: false })
        expect(shape.parse(declared, ["errors"])).toMatchObject({ ok: false })
    })

    test("today.md shows a failure over the last good report", () => {
        const stored = { state: { errors: 0 }, report: { status: "holds" as const, headline: "clean", run: "r1", at: "2026-11-28T09:00:00Z" }, history: [] }
        const failed = { id: "control-ci", runs: [{ id: "r2", status: "failed", reason: "ended without `axon control report`", claimedAt: "2026-11-28T10:00:00Z", finishedAt: "2026-11-28T10:01:00Z" }] } as unknown as Job
        const page = today({ entries: [{ name: "ci", path: ".agents/control/ci.vue", enabled: true, job: failed, stored: stored }], invalid: [], vitals: [], now: new Date() })
        expect(page).toContain("| ✗ | ci | failed | ended without `axon control report`")
        expect(page).toContain("## Needs you")
        expect(page).toContain("- errors: 0")
    })
})

describe("vitals", () => {
    const def = VITALS.coverage

    test("a control declares the vitals it measures, by name", () => {
        const read = meta.read(vue(`cron: "0 2 * * *", vitals: ["coverage", "errors"]`), "ci")
        expect(read.ok && read.meta.vitals).toEqual(["coverage", "errors"])
        expect(meta.read(vue(`cron: "0 2 * * *", vitals: ["happiness"]`), "ci")).toMatchObject({ ok: false, reason: expect.stringContaining("vitals must be") })
    })

    test("grades by the vital's direction", () => {
        expect(vital.grade(def, 85)).toBe("good")
        expect(vital.grade(def, 72)).toBe("fair")
        expect(vital.grade(def, 40)).toBe("bad")
        expect(vital.grade(VITALS.errors, 0)).toBe("good")
        expect(vital.grade(VITALS.errors, 9)).toBe("bad")
    })

    test("rolls paths up into their folders, keeping a measured folder's own value", () => {
        const paths = vital.rollup(def, { "lib/a/x.ts": 60, "lib/a/y.ts": 80, "lib/b": 90 })
        expect(paths["lib/a"]).toBe(70)
        expect(paths["lib"]).toBeCloseTo(76.67, 1)
        expect(paths["lib/b"]).toBe(90)
        expect(vital.rollup(VITALS.errors, { "a/x": 2, "a/y": 3 })["a"]).toBe(5)
    })

    test("heat: graded against a target, or relative to siblings for a count", () => {
        expect(vital.heat(def, { a: 85, b: 40 })).toEqual({ a: 0, b: 1 })
        const debt = vital.heat(VITALS.debt, vital.rollup(VITALS.debt, { "a/x": 6, "a/y": 2, "b/z": 2 }))
        expect(debt).toMatchObject({ a: 1, b: 0.25, "a/x": 1, "a/y": 1 / 3, "b/z": 1 / 3 })
    })

    test("refuses a measurement that can't be drawn, naming why", () => {
        const vitals = Vitals()
        const root = process.cwd()
        expect(vitals.parse(root, "coverage", "71.4", ["src=68"])).toMatchObject({ ok: true, value: { value: 71.4, by: { src: 68 } } })
        expect(vitals.parse(root, "coverage", "140", [])).toMatchObject({ ok: false, reason: "coverage: must be at most 100, got 140" })
        expect(vitals.parse(root, "coverage", "70", ["nowhere/x=1"])).toMatchObject({ ok: false, reason: expect.stringContaining("no such file") })
        expect(vitals.parse(root, "coverage", "70", ["../up=1"])).toMatchObject({ ok: false })
        expect(vitals.parse(root, "mood", "1", [])).toMatchObject({ ok: false, reason: expect.stringContaining("isn't a vital") })
    })
})
