import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { terminal } from "../jobs/fold"
import type { Job } from "../jobs/types"
import { vital, type VitalView } from "../vitals/index"
import type { Scanned } from "./scan"
import type { Stored } from "./store"

/** The workspace's one page, read by a person at any time. */
export const TODAY = join(".agents", "today.md")

export type Entry = { name: string; path: string; enabled: boolean; job: Job | null; stored: Stored }

/**
 * today.md: every control's last word, on one page.
 *
 * Built from the state files and the job log, never written by an agent, so
 * it's always true and costs nothing; a web view later reads the same data.
 * A run that failed shows its failure over its last report, because a stale
 * "holds" under a broken loop is the one lie this page must not tell.
 */
export function today(input: { entries: Entry[]; invalid: Scanned["invalid"]; vitals: VitalView[]; now: Date }): string {
    const { entries, invalid, now } = input
    const rows = entries.map(rowOf)
    const lines = [
        "# Today",
        "",
        `_Written by axon from \`.agents/control\` after every run, ${stamp(now)}. Don't edit; it's rewritten._`,
        "",
        "| | Control | Status | Report | When |",
        "|---|---|---|---|---|",
        ...rows.map(row => `| ${row.mark} | ${row.name} | ${row.status} | ${cell(row.said)} | ${row.when} |`),
        ...invalid.map(entry => `| ✗ | ${entry.path.replace(/^\.agents\/control\//, "")} | invalid | ${cell(entry.reason)} | |`),
    ]
    const needs = [
        ...rows.filter(row => row.needs).map(row => `- **${row.name}**: ${row.said}`),
        ...invalid.map(entry => `- **${entry.path.replace(/^\.agents\/control\//, "")}** can't be read: ${entry.reason}`),
    ]
    if (needs.length) lines.push("", "## Needs you", "", ...needs)
    if (input.vitals.length) {
        lines.push("", "## Vitals", "", "| Vital | Now | Change | Worst | Measured |", "|---|---|---|---|---|")
        for (const each of input.vitals) lines.push(vitalRow(each))
    }
    const states = entries.filter(entry => Object.keys(entry.stored.state).length)
    if (states.length) {
        lines.push("", "## State")
        for (const entry of states) {
            lines.push("", `**${entry.name}**`, "", ...Object.entries(entry.stored.state).map(([key, value]) => `- ${key}: ${Array.isArray(value) ? value.length ? value.join(", ") : "none" : String(value)}`))
        }
    }
    return `${lines.join("\n")}\n`
}

/** Written only when it says something new, so an idle workspace's git stays quiet. */
export function writeToday(workspace: string, page: string): void {
    const path = join(workspace, TODAY)
    // The stamp line changes every write; compare what's under it.
    const body = (text: string) => text.split("\n").filter(line => !line.startsWith("_Written by axon")).join("\n")
    if (existsSync(path) && body(readFileSync(path, "utf8")) === body(page)) return
    writeFileSync(path, page)
}

/** One vital: its value, the change since the first point a week back, and its worst path. */
function vitalRow(each: VitalView): string {
    const { def, latest } = each
    if (!latest) return ""
    const week = Date.parse(latest.at) - 7 * 24 * 3600_000
    const base = each.trend.find(point => Date.parse(point.at) >= week) ?? each.trend[0]!
    const delta = latest.value - base.value
    const better = def.good === "up" ? delta > 0 : delta < 0
    const change = delta === 0 ? "·" : `${delta > 0 ? "▲" : "▼"} ${vital.format(def, Math.abs(delta))} ${better ? "better" : "worse"}`
    const measured = Object.entries(latest.by).sort(([, a], [, b]) => def.good === "up" ? a - b : b - a)[0]
    const worst = measured ? `${measured[0]} ${vital.format(def, measured[1])}` : ""
    return `| ${def.title} | ${vital.format(def, latest.value)} | ${change} | ${cell(worst)} | ${when(latest.at)} |`
}

/** Where one control stands now: what today.md and the repo view both show. */
export type Row = { mark: string; name: string; status: string; said: string; when: string; at: string | null; needs: boolean }

export function rowOf(entry: Entry): Row {
    const last = entry.job?.runs.at(-1) ?? null
    const report = entry.stored.report
    const base = { name: entry.name, when: "", at: null, needs: false }
    if (last && !terminal(last.status)) {
        return { ...base, mark: "…", status: "running", said: report?.headline ?? "", when: when(last.claimedAt), at: last.claimedAt }
    }
    if (last?.status === "failed") return { ...base, mark: "✗", status: "failed", said: last.reason ?? "failed", when: when(last.finishedAt ?? last.claimedAt), at: last.finishedAt ?? last.claimedAt, needs: true }
    if (!entry.enabled) return { ...base, mark: "·", status: "off", said: report?.headline ?? "", when: report ? when(report.at) : "", at: report?.at ?? null }
    if (!report) return { ...base, mark: "·", status: "not run", said: "", when: "" }
    const mark = report.status === "holds" ? "✓" : report.status === "drifted" ? "⚠" : "✗"
    return { ...base, mark: mark, status: report.status, said: report.headline, when: when(report.at), at: report.at, needs: report.status !== "holds" }
}

/** A table cell holds one line, and a pipe would end it. */
export function cell(text: string): string {
    return text.replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|")
}

function when(iso: string): string {
    return stamp(new Date(iso))
}

/** `28 Nov 09:00`: absolute, because the page is read long after it's written. */
export function stamp(at: Date): string {
    const month = at.toLocaleString("en-GB", { month: "short" })
    return `${at.getDate()} ${month} ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`
}
