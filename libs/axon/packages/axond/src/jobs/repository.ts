import { join } from "node:path"
import { carried, local } from "../local"
import { Jobs, type JobsOpts } from "./jobs"
import type { Job } from "./types"

type RepositoryJobsOpts = {
    /** Repository root; job records are kept in its `.axon/work`. */
    workspace: string
    machineId?: () => string | null
    start?: (job: Job) => Promise<{ session: string }>
}

/**
 * RepositoryJobs — the canonical work store for one checkout.
 *
 * The daemon may remember which repositories it serves, but their work is
 * deliberately not daemon-global: a job, its recurring trigger and its event
 * history are project context and live beside the project, in its `.axon/`.
 * Not committed: the job log is the machine's record, and what a person reads
 * is rendered from it (`.agents/today.md`).
 */
export function RepositoryJobs(opts: RepositoryJobsOpts) {
    const input: JobsOpts = {
        // `.agents/work` is where these lived before, committed; carried once.
        root: carried(join(opts.workspace, ".agents", "work"), local(opts.workspace, "work")),
        workspace: opts.workspace,
        ...(opts.machineId ? { machineId: opts.machineId } : {}),
        ...(opts.start ? { start: opts.start } : {}),
    }
    const jobs = Jobs(input)

    return jobs
}

export type RepositoryJobsT = ReturnType<typeof RepositoryJobs>
