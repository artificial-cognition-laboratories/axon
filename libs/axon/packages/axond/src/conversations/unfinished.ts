import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Said } from "./talk"

/** Something an agent was in the middle of, and what it takes to go on with it. */
export type Unfinished = {
    agent: string
    session: string
    workspace?: string
    /** `cut`: at work when last heard of. `limit`: its model's plan was used up. */
    why: "cut" | "limit"
    /** When it was last known to be at it, or ran into the limit, ms. */
    at: number
    /** When the plan allows more, for a `limit` whose provider says. */
    until: number | null
    /** Goes on only when somebody says so. */
    ask: boolean
    /** Said to it, and in its log, but not read by its model yet. */
    unread: string[]
    /** Said to it, and still waiting for its turn: in no log. */
    queued: Said[]
}

/**
 * Unfinished — what every agent held here is in the middle of, on disk, so that a daemon that
 * stops, however it stops, leaves word of it for the next. A file for each: they are written as
 * work begins and ends, and one may hold pictures.
 */
export function UnfinishedWork(opts: { root: string }) {
    const file = (session: string): string => join(opts.root, `${encodeURIComponent(session)}.json`)
    const read = (path: string): Unfinished => JSON.parse(readFileSync(path, "utf8")) as Unfinished

    return {
        of: (session: string): Unfinished | null => existsSync(file(session)) ? read(file(session)) : null,

        list: (): Unfinished[] => existsSync(opts.root) ? readdirSync(opts.root).filter(name => name.endsWith(".json")).map(name => read(join(opts.root, name))) : [],

        keep(work: Unfinished): void {
            mkdirSync(opts.root, { recursive: true })
            const path = file(work.session)
            // Whole or not at all: a daemon stopped mid-write is what this is for.
            writeFileSync(`${path}.new`, JSON.stringify(work), { mode: 0o600 })
            renameSync(`${path}.new`, path)
        },

        forget(session: string): void {
            rmSync(file(session), { force: true })
        },
    }
}

export type UnfinishedT = ReturnType<typeof UnfinishedWork>
