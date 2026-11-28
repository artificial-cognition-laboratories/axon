import { err } from "@arcforge/err"
import { header, next, status, steps, tree, type Step, type TreeNode } from "@arcforge/arcline"
import { Credential } from "../../agents/index"
import type { Change, Plan, Started } from "../../controls/index"
import { matches, nextRun } from "../../schedule/cron"
import { terminal } from "../../jobs/fold"
import type { CliContext } from "./types"

/** Which run is writing; the TUI reads it from AXON_* or `--run`. */
type Writer = { workspace: string; control: string; run: string }

/** How often a waiting `axon control <ref>` reads the job log. */
const POLL_MS = 1000

/**
 * ControlCommands owns the `axon control` surface.
 *
 * Every verb goes to the RUNNING daemon: the daemon is what keeps controls, so
 * the plan shown is the one it acts on, not a second reading by a process
 * that exits when the command does.
 *
 * The view is `init`'s: a header, the steps the daemon took, a verdict, the
 * folder as a tree with at most two dim facts a row, then the next command.
 *
 *     Control plan
 *
 *     ✓ Scanning   2ms
 *     ✓ Planning   1ms
 *
 *     ✓ 1 to change
 *
 *     control/
 *       ├─ standards/
 *       │   └─ lint.vue    2pd  4h
 *       └─ ci.vue          new
 *
 *     ➜  axon control apply
 */
export function ControlCommands(opts: CliContext) {
    const r = opts.renderer
    const credential = Credential({})

    function render(plan: Plan, applied: boolean): string {
        const lines: string[] = ["", header(r, { title: applied ? "Control apply" : "Control plan" }), ""]
        const done: Step[] = [
            { label: "Scanning", state: "done", ms: plan.ms.scan },
            { label: "Planning", state: "done", ms: plan.ms.plan },
            ...(plan.ms.apply !== undefined ? [{ label: "Applying", state: "done" as const, ms: plan.ms.apply }] : []),
        ]
        lines.push(...steps(r, done), "")

        if (plan.changes.length === 0) {
            lines.push(status(r, "info", "no controls yet", "a .vue file in .agents/control is one"))
            return lines.join("\n")
        }

        const invalid = plan.changes.flatMap(change => change.kind === "hold" ? [change.invalid] : [])
        const changing = plan.changes.filter(change => change.kind !== "keep" && change.kind !== "hold").length
        lines.push(verdict(changing, invalid.length, applied), "")

        const root: TreeNode = { label: "control/", children: [] }
        for (const change of plan.changes) place(root, pathOf(change), noteOf(change))
        align(root.children ?? [], 0, widest(root.children ?? [], 0))
        lines.push(r.c.primary("control/"), ...tree(r, root.children ?? [], { counts: false, files: true, indent: 2 }))

        // Why each invalid file is invalid: too long for a dim column, and the
        // one thing on the screen a person has to act on.
        if (invalid.length) {
            lines.push("")
            for (const entry of invalid) lines.push(status(r, "fail", entry.path.replace(/^\.agents\/control\//, ""), entry.reason))
        }
        if (!applied && changing) lines.push("", next(r, "axon control apply"))
        return lines.join("\n")
    }

    function verdict(changing: number, invalid: number, applied: boolean): string {
        const said = [changing ? `${changing} ${applied ? "changed" : "to change"}` : "in step", ...(invalid ? [`${invalid} invalid`] : [])].join(" · ")
        return status(r, invalid ? "warn" : "ok", said)
    }

    function person() {
        const by = credential.actor()
        if (by === null || by.kind !== "human") {
            throw err("JOB_NEEDS_A_PERSON", {
                detail: "applying controls sets schedules, which is a person's decision: run it signed in, not from an agent",
                context: { verb: "control apply" },
            })
        }
        return by
    }

    return {
        /** The controls, what applying would change, and when each runs next. */
        async controlPlan(workspace: string, json = false): Promise<string> {
            const plan = await opts.client.controls.plan(workspace)
            if (json) return JSON.stringify(plan)
            return render(plan, false)
        },

        /** Make the workspace's jobs match its control files. A person's act. */
        async controlApply(workspace: string, json = false): Promise<string> {
            const plan = await opts.client.controls.apply({ workspace: workspace, by: person() })
            if (json) return JSON.stringify(plan)
            return render(plan, true)
        },

        /** Start one control now: `axon control <ref>`. The surface that shows it is the TUI's. */
        async controlStart(workspace: string, control: string): Promise<Started> {
            return await opts.client.controls.run({ workspace: workspace, control: control })
        },

        /**
         * The job once a run has ended. The run is the daemon's: a caller that
         * stops waiting (Ctrl-C) leaves it running and its ending recorded.
         */
        controlSettled: settled,

        /** `axon control set errors=3 files=a.ts`, from inside a run: the whole state after. */
        async controlSet(writer: Writer, pairs: string[], json = false): Promise<string> {
            const state = await opts.client.controls.set({ ...writer, pairs: pairs })
            if (json) return JSON.stringify(state)
            return Object.entries(state).map(([key, value]) => status(r, "ok", key, Array.isArray(value) ? `[${value.join(", ")}]` : String(value))).join("\n")
        },

        /** `axon vital coverage 71.4 apps/x=68`, from inside a run. */
        async controlVital(writer: Writer, said: { name: string; value: string; pairs: string[] }, json = false): Promise<string> {
            const point = await opts.client.controls.vital({ ...writer, ...said })
            if (json) return JSON.stringify(point)
            const paths = Object.keys(point.by).length
            return status(r, "ok", `${said.name} ${point.value}`, paths ? `and ${paths} path${paths === 1 ? "" : "s"}` : "")
        },

        /** `axon event deploy v0.1.20`: something happened, marked on the workspace's charts. */
        async controlEvent(workspace: string, kind: string, label: string, json = false): Promise<string> {
            const actor = credential.actor()
            const by = process.env.AXON_CONTROL ? `${process.env.AXON_CONTROL}:${process.env.AXON_RUN ?? "?"}` : actor?.kind === "human" ? actor.account : "unknown"
            await opts.client.dashboards.event({ workspace: workspace, kind: kind, label: label, by: by })
            if (json) return JSON.stringify({ kind: kind, label: label, by: by })
            return status(r, "ok", `${kind} ${label}`.trim(), `marked by ${by}`)
        },

        /** `axon control report holds "…"`, from inside a run. */
        async controlReport(writer: Writer, said: { status: string; headline: string }, json = false): Promise<string> {
            const stored = await opts.client.controls.report({ ...writer, ...said })
            if (json) return JSON.stringify(stored)
            return status(r, "ok", `reported ${stored.report?.status ?? said.status}`, "today.md is updated")
        },
    }

    /** The job once the run has ended, read from its log; polled, because the log is the record. */
    async function settled(workspace: string, id: string, run: string | null) {
        const jobs = opts.axond.workspaces.at(workspace).jobs
        for (;;) {
            const job = jobs.at(id)
            const attempt = job?.runs.find(entry => entry.id === run)
            if (!job || run === null || !attempt || terminal(attempt.status)) return job
            await Bun.sleep(POLL_MS)
        }
    }
}

/** Where a change sits in the folder tree, as segments below `.agents/control`. */
function pathOf(change: Change): string[] {
    const path = change.kind === "retire" ? `${change.job.slice("control-".length).replace(/\./g, "/")}.vue`
        : change.kind === "hold" ? change.invalid.path
        : change.control.path
    return path.replace(/^\.agents\/control\//, "").split("/")
}

/** Hang a leaf at its path, making the folders above it as needed. */
function place(root: TreeNode, segments: string[], note: string): void {
    let at = root
    for (const folder of segments.slice(0, -1)) {
        at.children ??= []
        let found = at.children.find(child => child.label === `${folder}/` && child.children)
        if (!found) {
            found = { label: `${folder}/`, children: [] }
            at.children.push(found)
        }
        at = found
    }
    at.children ??= []
    at.children.push({ label: segments[segments.length - 1]!, note: note })
}

/** Each tree level indents four columns; see arcline's tree. */
const INDENT = 4

/** The widest a leaf's label reaches, counting its depth, so every note can share one column. */
function widest(nodes: TreeNode[], depth: number): number {
    return Math.max(0, ...nodes.map(node => node.children ? widest(node.children, depth + 1) : depth * INDENT + node.label.length))
}

/**
 * Pad each leaf so its note starts at the same column at every depth.
 *
 * The tree aligns notes among siblings only, which leaves a nested file's
 * facts in a different column from the root's, and the eye reads the column.
 */
function align(nodes: TreeNode[], depth: number, column: number): void {
    for (const node of nodes) {
        if (node.children) align(node.children, depth + 1, column)
        else node.label = node.label.padEnd(column - depth * INDENT)
    }
}

/**
 * The dim column, two facts at most: how often and how soon, or the one word
 * that replaces them (new, changed, disabled, removed, invalid).
 */
function noteOf(change: Change): string {
    switch (change.kind) {
        case "hold": return "invalid"
        case "retire": return "removed"
        case "create": return change.control.meta.enabled ? `new  ${rate(change.control.meta.cron)}` : "new  disabled"
        case "pause": return "disabling"
        case "resume": return `enabling  ${rate(change.control.meta.cron)}`
        case "update":
        case "keep": {
            const m = change.control.meta
            const facts = m.enabled ? `${rate(m.cron)}  ${soon(nextRun(m.cron))}` : "disabled"
            return change.kind === "update" ? `changed  ${facts}` : facts
        }
    }
}

/** How often a cron fires, in the unit that reads best: `3ph`, `2pd`, `1pw`. */
function rate(cron: string): string {
    const start = new Date()
    start.setSeconds(0, 0)
    let count = 0
    for (let minute = 0; minute < 7 * 24 * 60; minute++) {
        if (matches(cron, new Date(start.getTime() + minute * 60_000))) count++
    }
    const perDay = count / 7
    if (perDay >= 24) return `${Math.round(perDay / 24)}ph`
    if (perDay >= 1) return `${Math.round(perDay)}pd`
    return count ? `${count}pw` : "never"
}

/** How soon, roughly: `5m`, `22m`, `2hr`, `3d`. */
function soon(at: number | null): string {
    if (at === null) return "never"
    const minutes = Math.max(1, Math.round((at - Date.now()) / 60_000))
    if (minutes < 60) return `${minutes}m`
    const hours = Math.round(minutes / 60)
    if (hours < 48) return `${hours}hr`
    return `${Math.round(hours / 24)}d`
}
