import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { brief, CLOSE, OPEN, writeBrief } from "../../src/controls/brief"
import type { Control } from "../../src/controls/scan"
import type { Job } from "../../src/jobs/types"

const now = new Date("2026-12-01T12:00:00Z")
const control = (name: string, description: string | null): Control => ({
    id: `control-${name}`,
    path: `.agents/control/${name}.vue`,
    route: name,
    meta: { name: name, cron: "0 3 * * *", enabled: true, runtime: "claude", description: description, timeout: 300, chrome: false, state: {}, vitals: [] },
})
const run = (id: string, day: number, rest: object) => ({ id: id, claimedAt: `2026-11-${day}T03:00:00Z`, startedAt: `2026-11-${day}T03:00:00Z`, finishedAt: `2026-11-${day}T03:42:00Z`, summary: null, reason: null, ...rest })
const report = (id: string, day: number, status: "holds" | "drifted", headline: string) => ({ status: status, headline: headline, run: id, at: `2026-11-${day}T03:42:00Z` })

const release = {
    control: control("release", "Ships whatever changed"),
    name: "release",
    path: ".agents/control/release.vue",
    enabled: true,
    job: { id: "control-release", runs: [
        run("r0", 20, { status: "finished" }),
        run("r1", 29, { status: "finished" }),
        run("r2", 30, { status: "failed", reason: "timed out" }),
        { ...run("r3", 30, {}), claimedAt: "2026-11-30T09:00:00Z", startedAt: "2026-11-30T09:00:00Z", finishedAt: "2026-11-30T09:42:00Z", status: "finished", summary: "I shipped terraverse@0.1.22.\n\nThe launcher gate was slow but green." },
    ] } as unknown as Job,
    stored: {
        state: { shipped: ["terraverse@0.1.22"], held: [] },
        report: report("r3", 30, "holds", "Shipped terraverse@0.1.22"),
        history: [report("r1", 29, "drifted", "Held launcher"), report("r3", 30, "holds", "Shipped terraverse@0.1.22")],
    },
}
const ci = { control: control("ci", null), name: "ci", path: ".agents/control/ci.vue", enabled: true, job: null, stored: { state: {}, report: null, history: [] } }

describe("brief", () => {
    const page = brief({ entries: [release, ci], invalid: [], now: now })

    test("lists the week's runs, newest first, each with its own result", () => {
        const rows = page.split("\n").filter(line => line.includes("| release |"))
        expect(rows).toHaveLength(3)
        expect(rows[0]).toContain("✓ holds | 42m | Shipped terraverse@0.1.22")
        expect(rows[1]).toContain("✗ failed | 42m | timed out")
        expect(rows[2]).toContain("⚠ drifted | 42m | Held launcher")
        expect(page).toContain("release 1/3 held · ci 0/0 held")
    })

    test("gives each control its entry: its last word, its state and its last session's account", () => {
        expect(page).toContain("### release")
        expect(page).toContain("_Ships whatever changed. `0 3 * * *`, `.agents/control/release.vue`._")
        expect(page).toContain("shipped: terraverse@0.1.22 · held: none")
        expect(page).toContain("> I shipped terraverse@0.1.22.\n>\n> The launcher gate was slow but green.")
        expect(page).toContain("### ci\n\n_`0 3 * * *`, `.agents/control/ci.vue`._\n\nNot run yet.")
    })

    test("says what needs a person first", () => {
        const failing = { ...release, job: { ...release.job!, runs: [...release.job!.runs, run("r4", 30, { status: "failed", reason: "ended without `axon control report`" })] } as Job }
        const out = brief({ entries: [failing, ci], invalid: [{ id: "control-x", path: ".agents/control/x.vue", reason: "no <script setup> block" }], now: now })
        expect(out).toContain("**Needs attention**\n\n- **release** failed: ended without `axon control report`")
        expect(out).toContain("- **x.vue** can't be read: no <script setup> block")
        expect(page).not.toContain("Needs attention")
    })
})

describe("writeBrief", () => {
    const workspace = () => mkdtempSync(join(tmpdir(), "brief-"))

    test("appends once, then replaces only between its markers", () => {
        const dir = workspace()
        writeFileSync(join(dir, "AGENTS.md"), "# Repo\n\nRules.\n")
        writeBrief(dir, `${OPEN}\none\n${CLOSE}`)
        writeBrief(dir, `${OPEN}\ntwo\n${CLOSE}`)
        expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toBe(`# Repo\n\nRules.\n\n${OPEN}\ntwo\n${CLOSE}\n`)
    })

    test("never creates AGENTS.md", () => {
        const dir = workspace()
        writeBrief(dir, `${OPEN}\none\n${CLOSE}`)
        expect(() => readFileSync(join(dir, "AGENTS.md"))).toThrow()
    })

    test("leaves the file alone when only the time changed", () => {
        const dir = workspace()
        const first = `${OPEN}\n_Written by axon at 1\nbody\n${CLOSE}`
        writeFileSync(join(dir, "AGENTS.md"), `# Repo\n\n${first}\n`)
        writeBrief(dir, first.replace("at 1", "at 2"))
        expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toContain("at 1")
    })
})
