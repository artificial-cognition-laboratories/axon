import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { routeTo, scan } from "../../src/controls/scan"

const control = (name?: string) => `<template lang="md">hi</template>\n<script setup lang="ts">\ndefineControl({ cron: "0 2 * * *"${name ? `, name: "${name}"` : ""} })\n</script>`

function workspace(files: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), "routes-"))
    for (const [path, source] of Object.entries(files)) {
        const full = join(root, ".agents", "control", path)
        mkdirSync(dirname(full), { recursive: true })
        writeFileSync(full, source)
    }
    return root
}

describe("control routes", () => {
    const root = workspace({ "ci.vue": control(), "terrain/plan.vue": control(), "terrain/index.vue": control(), "mods/check.vue": control("mods-check"), "mods/lint.vue": control() })
    const { controls } = scan(root)
    const to = (ref: string) => { const routed = routeTo(controls, ref); return routed.ok ? routed.control.path : routed.reason }

    test("a file's route is its path under the folder; index.vue is its folder", () => {
        expect(controls.map(c => [c.route, c.id])).toEqual([
            ["ci", "control-ci"],
            ["mods/check", "control-mods.check"],
            ["mods/lint", "control-mods.lint"],
            ["terrain", "control-terrain"],
            ["terrain/plan", "control-terrain.plan"],
        ])
        expect(controls.find(c => c.route === "terrain/plan")!.meta.name).toBe("terrain/plan")
    })

    test("takes a route, the file's path, or a declared name", () => {
        expect(to("terrain/plan")).toBe(".agents/control/terrain/plan.vue")
        expect(to("terrain")).toBe(".agents/control/terrain/index.vue")
        expect(to("terrain/")).toBe(".agents/control/terrain/index.vue")
        expect(to(".agents/control/terrain/plan.vue")).toBe(".agents/control/terrain/plan.vue")
        expect(to("mods-check")).toBe(".agents/control/mods/check.vue")
    })

    test("never guesses: no suffix matching, and a folder without an index lists what's in it", () => {
        expect(to("plan")).toContain("no readable control routes to plan")
        expect(to("mods")).toBe("mods is a folder of controls: mods/check, mods/lint")
    })

    test("two files with one route: the second is refused, naming the first", () => {
        const { invalid } = scan(workspace({ "terrain.vue": control(), "terrain/index.vue": control() }))
        expect(invalid).toEqual([{ id: "control-terrain", path: ".agents/control/terrain.vue", reason: "routes to terrain, as .agents/control/terrain/index.vue already does: rename one" }])
    })
})
