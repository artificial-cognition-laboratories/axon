import { existsSync, watch, type FSWatcher } from "node:fs"
import { join } from "node:path"
import type { RepositoryWorkT } from "../jobs/repository-work"
import { CONTROL_DIR } from "./scan"

type KeeperOpts = {
    workspace: string
    /** The workspace's jobs and their scheduler, built with a start that runs controls. */
    work: RepositoryWorkT
    /** Bring the jobs in line with the files; called at start and on every change. */
    reconcile: () => Promise<void>
}

/** A pause after the last change before reconciling, so a save that writes twice applies once. */
const SETTLE_MS = 500

/**
 * Keeper: one workspace's controls kept running while the daemon is up.
 *
 * It owns the two things that make a control folder live: the workspace's job
 * scheduler, which wakes due runs, and a watch on the folder, which applies an
 * edit the moment it's saved, so `enabled: false` is the whole off switch.
 */
export function Keeper(opts: KeeperOpts) {
    let watcher: FSWatcher | null = null
    let settle: ReturnType<typeof setTimeout> | undefined
    let chain: Promise<void> = Promise.resolve()

    /**
     * Reconciles one at a time: two overlapping applies would both create the
     * same job. The scheduler arms one timer for the soonest run and reads
     * cron only then, so it's re-armed after each: a changed cron moves it.
     */
    function queue(): void {
        chain = chain.then(opts.reconcile).then(() => {
            if (!watcher) return
            opts.work.scheduler.stop()
            opts.work.scheduler.start()
        }).catch(cause => {
            console.error(`[axon-controls] ${opts.workspace}: ${cause instanceof Error ? cause.message : String(cause)}`)
        })
    }

    return {
        workspace: opts.workspace,

        start(): void {
            if (watcher) return
            const dir = join(opts.workspace, CONTROL_DIR)
            if (!existsSync(dir)) throw new Error(`no control folder at ${dir}`)
            queue()
            opts.work.scheduler.start()
            watcher = watch(dir, { recursive: true }, () => {
                if (settle) clearTimeout(settle)
                settle = setTimeout(queue, SETTLE_MS)
            })
        },

        stop(): void {
            if (settle) clearTimeout(settle)
            watcher?.close()
            watcher = null
            opts.work.scheduler.stop()
        },
    }
}

export type KeeperT = ReturnType<typeof Keeper>
