import type { RepositoryJobsT } from "../jobs/repository"
import { terminal } from "../jobs/fold"
import { CONTROL_PREFIX } from "./scan"

/**
 * Close the control runs a previous daemon left open.
 *
 * A claude run is a child of the daemon that started it, so its ending is
 * heard only there: when that daemon goes, the run's log stays open forever
 * and anything waiting on it waits forever. A run whose process is gone has
 * failed, and says why.
 */
export function recover(jobs: RepositoryJobsT): void {
    for (const job of jobs.list()) {
        if (!job.id.startsWith(CONTROL_PREFIX)) continue
        const run = job.run
        if (!run || terminal(run.status)) continue
        const pid = /^claude:(\d+)$/.exec(run.session ?? "")?.[1]
        if (!pid || alive(Number(pid))) continue
        jobs.fail({ ref: job.id, run: run.id, reason: "lost: the daemon that started it stopped before it ended", by: { kind: "agent", session: "daemon", name: "axond" } })
    }
}

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}
