import { resolve } from "node:path"
import { err } from "@arcforge/err"
import type { RepositoryJobsT } from "../jobs/repository"
import { terminal } from "../jobs/fold"
import type { Point, VitalName, VitalsT } from "../vitals/index"
import { scan, type Control, type Scanned } from "./scan"
import { shape, STATUSES, type Shape, type State, type Status } from "./shape"
import { HISTORY, store, type Stored } from "./store"
import { brief, writeBrief } from "./brief"
import { today, writeToday, type Entry } from "./today"

type LedgerOpts = {
    /** The workspace's job log, shared with the scheduler and every verb. */
    jobs: (workspace: string) => RepositoryJobsT
    vitals: VitalsT
}

/** Which run is writing: what the daemon hands a run in its environment. */
export type Writer = { workspace: string; control: string; run: string }

/**
 * Ledger: what runs write about themselves, and the page built from it.
 *
 * A run writes only through here, by the CLI (`axon control set`, `report`),
 * so every value is checked against the control's declared shape the moment
 * it's written and a wrong one is refused with the reason, while the agent
 * can still fix it. Only the run that's going may write: a finished run, or
 * one control writing another's state, is refused.
 */
export function Ledger(opts: LedgerOpts) {
    /** The writer's control and stored state, once it's shown to be the run that's going. */
    function open(writer: Writer): { workspace: string; id: string; declared: Shape; vitals: VitalName[]; stored: Stored } {
        const workspace = resolve(writer.workspace)
        const job = opts.jobs(workspace).at(writer.control)
        const run = job?.runs.find(entry => entry.id === writer.run)
        if (!job || !run || terminal(run.status)) {
            throw err("CONTROL_NOT_RUNNING", {
                detail: `${writer.control} has no run ${writer.run} going: state is written only by a control's own run, while it runs`,
                context: { control: writer.control, run: writer.run },
            })
        }
        const control = scan(workspace).controls.find(entry => entry.id === writer.control)
        if (!control) throw err("CONTROL_NOT_FOUND", { detail: `${writer.control}'s file can't be read now: \`axon control plan\` says why`, context: { control: writer.control } })
        return { workspace: workspace, id: control.id, declared: control.meta.state, vitals: control.meta.vitals, stored: store.read(workspace, control.id) }
    }

    function standing(root: string): { entries: (Entry & { control: Control })[]; scanned: Scanned } {
        const scanned = scan(root)
        const jobs = opts.jobs(root)
        const entries = scanned.controls.map(control => ({
            control: control,
            name: control.meta.name,
            path: control.path,
            enabled: control.meta.enabled,
            job: jobs.at(control.id) ?? null,
            stored: store.read(root, control.id),
        }))
        return { entries: entries, scanned: scanned }
    }

    function bad(reason: string, writer: Writer): never {
        throw err("CONTROL_BAD_STATE", { detail: reason, context: { control: writer.control } })
    }

    return {
        /** Set some of the state's fields; the rest keep what they had. Returns the whole state. */
        set(input: Writer & { pairs: string[] }): State {
            const at = open(input)
            const parsed = shape.parse(at.declared, input.pairs)
            if (!parsed.ok) bad(parsed.reason, input)
            const state = { ...at.stored.state, ...parsed.value }
            store.write(at.workspace, at.id, { ...at.stored, state: state })
            return state
        },

        /** A standard measurement, from a run whose control declares it: `axon vital coverage 71.4 path=68`. */
        vital(input: Writer & { name: string; value: string; pairs: string[] }): Point {
            const at = open(input)
            if (!at.vitals.some(name => name === input.name)) {
                bad(`${input.control} doesn't declare the vital "${input.name}" (it declares ${at.vitals.length ? at.vitals.join(", ") : "none"}: add it to vitals in defineControl)`, input)
            }
            const parsed = opts.vitals.parse(at.workspace, input.name, input.value, input.pairs)
            if (!parsed.ok) bad(parsed.reason, input)
            const point: Point = { at: new Date().toISOString(), control: at.id, run: input.run, value: parsed.value.value, by: parsed.value.by }
            opts.vitals.record(at.workspace, parsed.value.name, point)
            return point
        },

        /**
         * The run's word on its set point. Refused until every declared field
         * has a value, so a report never stands over a half-written state.
         */
        report(input: Writer & { status: string; headline: string }): Stored {
            const at = open(input)
            if (!(STATUSES as readonly string[]).includes(input.status)) bad(`status must be one of ${STATUSES.join(", ")}, got "${input.status}"`, input)
            if (input.headline.trim() === "") bad("a report needs a headline: one line a person reads in today.md", input)
            const missing = shape.missing(at.declared, at.stored.state)
            if (missing.length) bad(`set ${missing.join(", ")} first (\`axon control set ${missing.map(key => `${key}=…`).join(" ")}\`)`, input)
            const unmeasured = at.vitals.filter(name => opts.vitals.latest(at.workspace, name)?.run !== input.run)
            if (unmeasured.length) bad(`measure ${unmeasured.join(", ")} first (\`axon vital ${unmeasured[0]} <value> [path=value…]\`)`, input)
            const report = { status: input.status as Status, headline: input.headline.trim(), run: input.run, at: new Date().toISOString() }
            // A second report from the same run replaces its first.
            const history = [...at.stored.history.filter(entry => entry.run !== input.run), report].slice(-HISTORY)
            const stored: Stored = { ...at.stored, report: report, history: history }
            store.write(at.workspace, at.id, stored)
            return stored
        },

        /** Whether this run reported. A run that ends without doing so has failed. */
        reported(workspace: string, id: string, run: string): boolean {
            return store.read(workspace, id).report?.run === run
        },

        /** Rebuild today.md and AGENTS.md's brief from the folder, the state files and the job log. */
        refresh(workspace: string): void {
            const root = resolve(workspace)
            const { entries, scanned } = standing(root)
            const now = new Date()
            writeToday(root, today({ entries: entries, invalid: scanned.invalid, vitals: opts.vitals.list(root), now: now }))
            writeBrief(root, brief({ entries: entries, invalid: scanned.invalid, now: now }))
        },

        /** Every control with its job and stored state, and the scan they came from. */
        standing: standing,
    }
}

export type LedgerT = ReturnType<typeof Ledger>
