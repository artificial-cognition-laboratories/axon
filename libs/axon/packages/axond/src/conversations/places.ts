import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import type { Place } from "../launcher/doors"

/** Sessions remembered, the newest. */
const KEPT = 500

/** Places — which world each session was sent into, kept on disk so it can be gone back to after a restart. */
export function Places(opts: { path: string }) {
    function read(): Record<string, Place> {
        return existsSync(opts.path) ? JSON.parse(readFileSync(opts.path, "utf8")) as Record<string, Place> : {}
    }

    function write(places: [string, Place][]): void {
        mkdirSync(dirname(opts.path), { recursive: true })
        // Whole or not at all: a daemon stopped mid-write must not lose the rest.
        writeFileSync(`${opts.path}.new`, JSON.stringify(Object.fromEntries(places.slice(-KEPT)), null, 2), { mode: 0o600 })
        renameSync(`${opts.path}.new`, opts.path)
    }

    return {
        of: (session: string): Place | null => read()[session] ?? null,

        keep(session: string, place: Place): void {
            write([...Object.entries(read()).filter(([other]) => other !== session), [session, place]])
        },

        /** It left, and is in no world now. */
        forget(session: string): void {
            const places = Object.entries(read())
            const others = places.filter(([other]) => other !== session)
            if (others.length < places.length) write(others)
        },
    }
}

export type PlacesT = ReturnType<typeof Places>
