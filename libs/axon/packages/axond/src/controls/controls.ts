import { existsSync } from "node:fs"
import { join, resolve } from "node:path"
import { err } from "@arcforge/err"
import type { Actor, Job } from "../jobs/types"
import type { RepositoryJobsT } from "../jobs/repository"
import { RepositoryWork, type RepositoryWorkT } from "../jobs/repository-work"
import type { RunnerT } from "../jobs/runner"
import type { WorkspacesT } from "../jobs/workspaces"
import { frame } from "./frame"
import { Keeper, type KeeperT } from "./keeper"
import type { Point, VitalsT } from "../vitals/index"
import { Ledger, type Writer } from "./ledger"
import { briefOf, plan, type Change, type Plan } from "./plan"
import { overview, type Overview } from "./overview"
import { recover } from "./recover"
import { render } from "./render"
import { Runtimes } from "./runtimes"
import { CONTROL_DIR, CONTROL_PREFIX, scan } from "./scan"
import type { State } from "./shape"
import { store, type Stored } from "./store"

type ControlsOpts = {
    /** Which workspaces this daemon knows; a control workspace is one of them. */
    workspaces: WorkspacesT
    /** Boots an axon agent for a job: a control's axon runtime, and any other scheduled job. */
    runner: RunnerT
    /** Who an automatic apply acts for: the signed-in person, or null when nobody is. */
    owner: () => Actor | null
    /** Where each run's runtime output is written. */
    logs: string
    machineId?: () => string | null
    /** The command a run calls back on (`axon control set`): this daemon's own CLI. */
    cli: string
    /** The workspace's standard measurements, which runs write and views read. */
    vitals: VitalsT
    /** The `claude` executable; a seam for tests. */
    claude?: string
}

/**
 * Controls: a workspace's `.agents/control/**\/*.vue` files, kept as its jobs
 * and run on their schedules.
 *
 * The folder is the desired state and the jobs are the actual: `plan` says
 * what differs, `apply` makes it so. A control is one scheduled job, so its
 * runs, reports and a person's acknowledgements are the job log's. Nothing a
 * file says is stored: it's read again on every plan and at every run.
 */
export function Controls(opts: ControlsOpts) {
    const runtimes = Runtimes({ axon: (job, prompt) => opts.runner.start(job, prompt), ...(opts.claude ? { claude: opts.claude } : {}) })
    /** One per workspace, so the scheduler, the watch and every verb share one store. */
    const works = new Map<string, RepositoryWorkT>()
    const keepers = new Map<string, KeeperT>()
    let keeping = false
    /** How long each run's template took to render, by run id, for the one surface that shows it. */
    const rendered = new Map<string, number>()
    const ledger = Ledger({ jobs: workspace => work(workspace).jobs, vitals: opts.vitals })

    function work(workspace: string): RepositoryWorkT {
        const root = opts.workspaces.register(workspace)
        let found = works.get(root)
        if (!found) {
            found = RepositoryWork({ workspace: root, start: job => start(root, job), ...(opts.machineId ? { machineId: opts.machineId } : {}) })
            works.set(root, found)
        }
        return found
    }

    function planned(workspace: string): Plan {
        const root = resolve(workspace)
        frame(root)
        const began = performance.now()
        const scanned = scan(root)
        const mid = performance.now()
        const made = plan(root, scanned, work(root).jobs.list())
        return { ...made, ms: { scan: mid - began, plan: performance.now() - mid } }
    }

    async function apply(workspace: string, by: Actor): Promise<Plan> {
        const done = planned(workspace)
        const began = performance.now()
        const jobs = work(done.workspace).jobs
        for (const change of done.changes) await carry(jobs, change, done.workspace, by)
        ledger.refresh(done.workspace)
        return { ...done, ms: { ...done.ms, apply: performance.now() - began } }
    }

    /**
     * Start a claimed run of any job in a control workspace.
     *
     * The scheduler wakes every scheduled job in the workspace, so a job that
     * isn't a control's goes to the runner as it would anywhere else.
     */
    async function start(workspace: string, job: Job): Promise<{ session: string }> {
        if (!job.id.startsWith(CONTROL_PREFIX)) return opts.runner.start(job)
        const run = job.run
        if (run === null) throw new Error(`job ${job.ref} has no claimed run to start`)
        frame(workspace)
        const control = scan(workspace).controls.find(entry => entry.id === job.id)
        if (!control) {
            throw err("CONTROL_NOT_FOUND", { detail: `${job.id} has no readable control file: \`axon control plan\` says why`, context: { job: job.id } })
        }
        const rendering = performance.now()
        const prompt = await render({ control: control, job: job, workspace: workspace, stored: store.read(workspace, control.id), cli: opts.cli })
        rendered.set(run.id, performance.now() - rendering)
        const agent: Actor = { kind: "agent", session: `control:${run.id}`, name: control.meta.name }
        const jobs = work(workspace).jobs
        // The run may have answered for itself (`axon job <ref> -ar`); a second
        // ending would contradict the first.
        const open = () => jobs.at(job.id)?.run?.id === run.id && !["finished", "failed", "cancelled"].includes(jobs.at(job.id)!.run!.status)
        return runtimes[control.meta.runtime]({
            job: job,
            prompt: prompt,
            workspace: workspace,
            actor: control.meta.name,
            timeoutMs: control.meta.timeout * 60_000,
            log: join(opts.logs, job.id, `${run.id}.log`),
            // Who's writing, for `axon control set` and `report`; the run may cd anywhere.
            env: { AXON_CONTROL_WORKSPACE: workspace, AXON_CONTROL: job.id, AXON_RUN: run.id },
            report: {
                finish: summary => {
                    if (!open()) return
                    // A run that never said whether its set point holds leaves
                    // today.md showing the last one that did: that's a failure.
                    if (!ledger.reported(workspace, job.id, run.id)) jobs.fail({ ref: job.id, run: run.id, reason: "ended without `axon control report`", by: agent })
                    else jobs.finish({ ref: job.id, run: run.id, summary: summary, by: agent })
                    ledger.refresh(workspace)
                },
                fail: reason => {
                    if (open()) jobs.fail({ ref: job.id, run: run.id, reason: reason, by: agent })
                    ledger.refresh(workspace)
                },
            },
        })
    }

    /** Keep a workspace live: its scheduler running and its folder watched. Idempotent. */
    function keep(workspace: string): void {
        const root = resolve(workspace)
        if (keepers.has(root) || !existsSync(join(root, CONTROL_DIR))) return
        recover(work(root).jobs)
        const keeper = Keeper({
            workspace: root,
            work: work(root),
            reconcile: async () => {
                const by = opts.owner()
                if (by === null || by.kind !== "human") throw new Error("controls not applied: nobody is signed in (`axon login`), and setting a schedule is a person's act")
                await apply(root, by)
            },
        })
        keepers.set(root, keeper)
        keeper.start()
    }

    return {
        /** What applying would change. Reads the folder and the jobs; writes nothing. */
        plan(workspace: string): Plan {
            if (keeping) keep(workspace)
            return planned(workspace)
        },

        /**
         * Make the jobs match the folder, and return the plan that was carried out.
         *
         * `by` must be a person: configuring and pausing a schedule are a
         * person's decisions in the job log, and the file being applied is what
         * that person wrote. An agent applying a control could set its own goal.
         */
        async apply(input: { workspace: string; by: Actor }): Promise<Plan> {
            const done = await apply(input.workspace, input.by)
            if (keeping) keep(input.workspace)
            return done
        },

        /**
         * Run one control now, outside its schedule. Takes its path or job id.
         *
         * Through the job's own `start`, so it is claimed, recorded and ended
         * exactly as a scheduled run would be; a run already going is left be.
         */
        async run(input: { workspace: string; control: string }): Promise<Started> {
            const root = resolve(input.workspace)
            frame(root)
            const scanning = performance.now()
            const wanted = input.control.replace(/\\/g, "/").replace(/^\.\//, "")
            const found = scan(root).controls.find(c => c.id === wanted || c.path === wanted || c.path === join(CONTROL_DIR, wanted).replace(/\\/g, "/") || c.path.endsWith(`/${wanted}`) || c.path.endsWith(`/${wanted}.vue`) || c.meta.name === wanted)
            if (!found) throw err("CONTROL_NOT_FOUND", { detail: `no readable control matches ${input.control}: \`axon control plan\` lists them`, context: { control: input.control } })
            const jobs = work(root).jobs
            if (!jobs.at(found.id)) throw err("CONTROL_NOT_APPLIED", { detail: `${found.path} has no job yet: \`axon control apply\` first`, context: { control: found.id } })
            const scanned = performance.now() - scanning
            const job = await jobs.start(found.id)
            const render = job.run ? rendered.get(job.run.id) ?? 0 : 0
            if (job.run) rendered.delete(job.run.id)
            return { job: job, ms: { scan: scanned, render: render } }
        },

        /** A run setting some of its state: `axon control set errors=3`. */
        set(input: Writer & { pairs: string[] }): State {
            return ledger.set(input)
        },

        /** The repository at a glance: controls, vitals, its parts and recent runs. What the repo view draws. */
        overview(workspace: string): Overview {
            const root = resolve(workspace)
            const { entries, scanned } = ledger.standing(root)
            return overview({ workspace: root, entries: entries, scanned: scanned, vitals: opts.vitals.list(root), now: Date.now() })
        },

        /** Every run of every control, as a chart counts them. */
        runs(workspace: string): { at: string; control: string; status: string }[] {
            const { entries } = ledger.standing(resolve(workspace))
            return entries.flatMap(entry => (entry.job?.runs ?? []).map(run => ({ at: run.finishedAt ?? run.claimedAt, control: entry.name, status: run.status })))
        },

        /** A run's measurement: `axon vital coverage 71.4 apps/x=68`. Rebuilds today.md. */
        vital(input: Writer & { name: string; value: string; pairs: string[] }): Point {
            const point = ledger.vital(input)
            ledger.refresh(input.workspace)
            return point
        },

        /** A run's word on its set point: `axon control report holds "…"`. Rebuilds today.md. */
        report(input: Writer & { status: string; headline: string }): Stored {
            const stored = ledger.report(input)
            ledger.refresh(input.workspace)
            return stored
        },

        /** Keep every known workspace that has controls. The daemon calls this once, at serve. */
        start(): void {
            keeping = true
            for (const workspace of opts.workspaces.list()) keep(workspace)
        },

        stop(): void {
            keeping = false
            for (const keeper of keepers.values()) keeper.stop()
            keepers.clear()
        },
    }
}

export type ControlsT = ReturnType<typeof Controls>

/** A run just started by hand: its job, and how long finding and rendering it took. */
export type Started = { job: Job; ms: { scan: number; render: number } }

/** One change, made through the job log's own verbs so every rule they hold still holds. */
async function carry(jobs: RepositoryJobsT, change: Change, workspace: string, by: Actor): Promise<void> {
    switch (change.kind) {
        case "create": {
            const { control } = change
            // An empty brief makes a draft, which starts nothing; the brief is
            // written next, by a verb that never starts a run either.
            await jobs.create({ id: control.id, brief: "", title: control.meta.name, cwd: workspace, paths: [control.path], by: by })
            jobs.brief({ ref: control.id, brief: briefOf(control), by: by })
            jobs.configureSchedule({ ref: control.id, every: control.meta.cron, by: by })
            if (!control.meta.enabled) jobs.pauseSchedule({ ref: control.id, by: by })
            return
        }
        case "update":
            for (const field of change.fields) {
                if (field.field === "title") jobs.title({ ref: change.job, title: field.to, by: by })
                if (field.field === "brief") jobs.brief({ ref: change.job, brief: field.to, by: by })
                if (field.field === "cron") jobs.configureSchedule({ ref: change.job, every: field.to, by: by })
            }
            return
        case "resume":
            jobs.resumeSchedule({ ref: change.job, by: by })
            return
        case "pause":
        case "retire":
            jobs.pauseSchedule({ ref: change.job, by: by })
            return
        case "hold":
            if (change.job) jobs.pauseSchedule({ ref: change.job, by: by })
            return
        case "keep":
            return
    }
}
