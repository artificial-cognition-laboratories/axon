/**
 * Mock history for a workspace's dashboards, while we work out what they
 * should show: 90 days of vitals and deploys, written through the same
 * files real runs write (`.axon/vitals`, `.axon/events`), every point marked
 * `control: "mock"` so it can't be mistaken for a measurement.
 *
 *   bun scripts/mock-vitals.ts <workspace> <path>…     paths: folders to measure by
 *   bun scripts/mock-vitals.ts <workspace> --clear     remove every mock point
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const [workspace, ...rest] = process.argv.slice(2)
if (!workspace) throw new Error("usage: bun scripts/mock-vitals.ts <workspace> <path>… | --clear")
const dir = (part: string) => join(workspace, ".axon", part)
const lines = (path: string) => existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : []

const VITALS = ["coverage", "errors", "failures", "duration", "debt"] as const
if (rest[0] === "--clear") {
    for (const file of [...VITALS.map(name => join(dir("vitals"), `${name}.jsonl`)), join(dir("events"), "deploy.jsonl"), join(dir("events"), "release.jsonl")]) {
        if (!existsSync(file)) continue
        writeFileSync(file, lines(file).filter(line => !/"(control|by)":"mock"/.test(line)).map(line => `${line}\n`).join(""))
    }
    process.exit(0)
}
const paths = rest.filter(path => existsSync(join(workspace, path)))
if (!paths.length) throw new Error("give folders to measure by, relative to the workspace")

// Seeded, so the same call draws the same picture.
let seed = 7
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
const DAY = 24 * 3600_000
const now = Date.now()

const shape = {
    coverage: (day: number, i: number) => Math.min(100, Math.max(20, 58 + i * 4 + day * 0.08 + Math.sin(day / 9 + i) * 3 + (random() - 0.5) * 2)),
    errors: (day: number, i: number) => Math.max(0, Math.round((i % 3) + Math.sin(day / 6 + i) * 2 + random() * 2 - (day > 70 ? 1 : 0))),
    failures: (day: number, i: number) => random() < 0.15 + (i === 1 ? 0.1 : 0) ? 1 : 0,
    duration: (day: number, i: number) => 600 + i * 40 + day * 2 + (random() - 0.5) * 60,
    debt: (day: number, i: number) => Math.max(0, Math.round(i + 2 + day / 30 - (day > 60 ? 2 : 0) + random())),
}
const total = { coverage: "mean", errors: "sum", failures: "sum", duration: "max", debt: "sum" } as const

mkdirSync(dir("vitals"), { recursive: true })
mkdirSync(dir("events"), { recursive: true })
for (const name of VITALS) {
    const out: string[] = []
    for (let day = 0; day < 90; day++) {
        const by = Object.fromEntries(paths.map((path, i) => [path, Math.round(shape[name](day, i) * 10) / 10]))
        const values = Object.values(by)
        const value = total[name] === "mean" ? values.reduce((a, b) => a + b, 0) / values.length : total[name] === "max" ? Math.max(...values) : values.reduce((a, b) => a + b, 0)
        out.push(JSON.stringify({ at: new Date(now - (89 - day) * DAY + 9 * 3600_000 - now % DAY).toISOString(), control: "mock", run: `mock-${day}`, value: Math.round(value * 10) / 10, by: by }))
    }
    const file = join(dir("vitals"), `${name}.jsonl`)
    // Mock history goes before the real points, so a real run is still the latest.
    writeFileSync(file, [...out, ...lines(file).filter(line => !line.includes('"control":"mock"'))].map(line => `${line}\n`).join(""))
}
const deploys: string[] = []
let version = 10
for (let day = 0; day < 90; day += 3 + Math.floor(random() * 5)) {
    deploys.push(JSON.stringify({ at: new Date(now - (89 - day) * DAY).toISOString(), kind: "deploy", label: `v0.1.${version++}`, by: "mock" }))
}
writeFileSync(join(dir("events"), "deploy.jsonl"), [...deploys, ...lines(join(dir("events"), "deploy.jsonl")).filter(line => !line.includes('"by":"mock"'))].map(line => `${line}\n`).join(""))
console.log(`mocked ${VITALS.length} vitals × 90 days over ${paths.length} paths, and ${deploys.length} deploys`)
