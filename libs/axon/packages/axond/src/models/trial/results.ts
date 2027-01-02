import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { err } from "@arcforge/err"
import type { TrialResult } from "./types"

/**
 * Results — how each model last did on this machine, by repository.
 *
 * Whether a model runs here is otherwise a reading of its file names. This is
 * what came of it. What was asked and answered is never written down.
 */
export function Results(opts: { /** Where they are written down. */ path: string }) {
    /** Read each time: two daemons may share the store. */
    function read(): Record<string, TrialResult> {
        if (!existsSync(opts.path)) return {}
        try {
            return JSON.parse(readFileSync(opts.path, "utf-8"))
        } catch (cause) {
            throw err("MODEL_LOAD_FAILED", { detail: `${opts.path}, which says how models did here, cannot be read`, cause: cause })
        }
    }

    return {
        /** How every model that was tried last did. */
        all: read,

        note(model: string, result: TrialResult): void {
            const all = { ...read(), [model]: result }
            mkdirSync(dirname(opts.path), { recursive: true })
            writeFileSync(`${opts.path}.part`, `${JSON.stringify(all, null, 2)}\n`)
            renameSync(`${opts.path}.part`, opts.path)
        },
    }
}

export type ResultsT = ReturnType<typeof Results>
