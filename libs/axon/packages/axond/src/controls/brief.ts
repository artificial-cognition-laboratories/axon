import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { terminal } from "../jobs/fold"
import type { JobRun } from "../jobs/types"
import type { Control, Scanned } from "./scan"
import type { Report } from "./store"
import { cell, rowOf, stamp, type Entry } from "./today"

/**
 * The brief: the control loops' standing, written into the workspace's
 * AGENTS.md so every agent working there knows, without being told, what
 * the loops did this week, what's working and what's broken.
 *
 * An overview first (what needs a person, every run of the last seven days),
 * then a short entry per control: what it is, its last word, its state, and
 * the last run's own account of itself, its final message. Built from the
 * state files and the job log, never written by an agent, so it can't drift;
 * it's kept short because every agent in the repo pays for it in tokens.
 */
export const AGENTS = "AGENTS.md"
export const OPEN = "<!-- axon:controls -->"
export const CLOSE = "<!-- /axon:controls -->"

type BriefEntry = Entry & { control: Control }

/** The window the runs table covers. */
const WEEK = 7 * 24 * 3600_000
/** The longest session account shown; past it, whole paragraphs are dropped from the end. */
const ACCOUNT = 1200
const STAMP = "_Written by axon"

export function brief(input: { entries: BriefEntry[]; invalid: Scanned["invalid"]; now: Date }): string {
    const { entries, invalid, now } = input
    const since = now.getTime() - WEEK
    const lines = [
        OPEN,
        "## Control loops",
        "",
        `${STAMP} from \`.agents/control\` after every run, ${stamp(now)}. Don't edit; it's rewritten. More: \`.agents/today.md\`, \`axon control\`._`,
        "",
    ]
    const needs = [
        ...entries.map(entry => ({ entry: entry, row: rowOf(entry) })).filter(each => each.row.needs).map(each => `- **${each.entry.name}** ${each.row.status}: ${oneLine(each.row.said)} (${each.row.when})`),
        ...invalid.map(entry => `- **${short(entry.path)}** can't be read: ${oneLine(entry.reason)}`),
    ]
    if (needs.length) lines.push("**Needs attention**", "", ...needs, "")

    const runs = entries.flatMap(entry => (entry.job?.runs ?? []).filter(run => Date.parse(run.claimedAt) >= since).map(run => ({ entry: entry, run: run })))
    runs.sort((a, b) => Date.parse(b.run.claimedAt) - Date.parse(a.run.claimedAt))
    lines.push("### Past 7 days", "")
    if (runs.length) {
        lines.push("| When | Control | Result | Took | Said |", "|---|---|---|---|---|")
        for (const { entry, run } of runs) {
            const result = resultOf(run, entry.stored.history)
            lines.push(`| ${stamp(new Date(run.claimedAt))} | ${entry.name} | ${result.mark} ${result.status} | ${took(run, now)} | ${cell(result.said)} |`)
        }
        lines.push("", entries.map(entry => tally(entry, runs.filter(each => each.entry === entry).map(each => each.run))).join(" · "))
    } else {
        lines.push("No runs.")
    }

    for (const entry of entries) lines.push("", ...section(entry))
    lines.push(CLOSE)
    return lines.join("\n")
}

/**
 * Put the brief into AGENTS.md: between its markers, or at the end the first
 * time. Never creates the file, which is the person's; written only when the
 * brief says something new, so an idle repo's git stays quiet.
 */
export function writeBrief(workspace: string, section: string): void {
    const path = join(workspace, AGENTS)
    if (!existsSync(path)) return
    const page = readFileSync(path, "utf8")
    const start = page.indexOf(OPEN)
    const end = page.indexOf(CLOSE, start)
    const next = start >= 0 && end >= 0
        ? `${page.slice(0, start)}${section}${page.slice(end + CLOSE.length)}`
        : `${page.trimEnd()}\n\n${section}\n`
    if (unstamped(next) === unstamped(page)) return
    writeFileSync(path, next)
}

/** One control's entry: what it is, its last word, its state, its last run's account. */
function section(entry: BriefEntry): string[] {
    const meta = entry.control.meta
    const row = rowOf(entry)
    const lines = [`### ${entry.name}`, "", `_${meta.description ? `${meta.description}. ` : ""}\`${meta.cron}\`${meta.enabled ? "" : " (off)"}, \`${entry.path}\`._`, ""]
    lines.push(row.status === "not run" ? "Not run yet." : `${row.mark} **${row.status}**${row.when ? `, ${row.when}` : ""}${row.said ? `: ${oneLine(row.said)}` : ""}`)
    const state = Object.entries(entry.stored.state)
    if (state.length) lines.push("", state.map(([key, value]) => `${key}: ${Array.isArray(value) ? value.length ? value.join(", ") : "none" : String(value)}`).join(" · "))
    const last = [...(entry.job?.runs ?? [])].reverse().find(run => run.summary?.trim())
    if (last) lines.push("", `Last session (${stamp(new Date(last.finishedAt ?? last.claimedAt))}):`, "", ...account(last.summary!).split("\n").map(line => line ? `> ${line}` : ">"))
    return lines
}

/** How one run ended, by its report when it made one, by its status when not. */
function resultOf(run: JobRun, history: Report[]): { mark: string; status: string; said: string } {
    if (!terminal(run.status)) return { mark: "…", status: "running", said: "" }
    if (run.status === "failed") return { mark: "✗", status: "failed", said: run.reason ?? "" }
    if (run.status === "cancelled") return { mark: "·", status: "cancelled", said: run.reason ?? "" }
    const report = history.find(entry => entry.run === run.id)
    if (!report) return { mark: "✓", status: "finished", said: "" }
    const mark = report.status === "holds" ? "✓" : report.status === "drifted" ? "⚠" : "✗"
    return { mark: mark, status: report.status, said: report.headline }
}

/** `release 6/7 held`: how many of the week's finished runs held their set point. */
function tally(entry: BriefEntry, runs: JobRun[]): string {
    const done = runs.filter(run => terminal(run.status) && run.status !== "cancelled")
    const held = done.filter(run => resultOf(run, entry.stored.history).status === "holds")
    return `${entry.name} ${held.length}/${done.length} held`
}

/** The session's own words, cut at a paragraph so it stays a few lines. */
function account(summary: string): string {
    const paragraphs = summary.trim().split(/\n\s*\n/)
    let out = paragraphs[0]!
    for (const paragraph of paragraphs.slice(1)) {
        if (out.length + paragraph.length > ACCOUNT) return `${out}\n\n…`
        out = `${out}\n\n${paragraph}`
    }
    return out.length > ACCOUNT * 1.5 ? `${out.slice(0, ACCOUNT)}…` : out
}

function took(run: JobRun, now: Date): string {
    const start = Date.parse(run.startedAt ?? run.claimedAt)
    const end = run.finishedAt ? Date.parse(run.finishedAt) : now.getTime()
    const seconds = Math.max(0, Math.round((end - start) / 1000))
    if (seconds < 60) return `${seconds}s`
    const minutes = Math.round(seconds / 60)
    return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}`
}

function unstamped(text: string): string {
    return text.split("\n").filter(line => !line.startsWith(STAMP)).join("\n")
}

function short(path: string): string {
    return path.replace(/^\.agents\/control\//, "")
}

function oneLine(text: string): string {
    return text.replace(/\s*\n\s*/g, " ")
}
