import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs"
import { local } from "../local"

/**
 * Something that happened, at a moment: a deploy, a release, an incident.
 *
 * Vitals say how the repository is; events say what was done to it. A chart
 * counts them (deploys a week) or marks them on a line (coverage, with each
 * release drawn where it shipped), which is how a change is tied to its cause.
 */
export type Event = {
    at: string
    kind: string
    /** One line a person reads on the marker: `v0.1.20`. */
    label: string
    /** Who said so: a person's account, or a control's run. */
    by: string
}

type Read<T> = { ok: true; value: T } | { ok: false; reason: string }

/** A kind is a name a chart can be asked for: `deploy`, `release`, `incident`. */
const KIND = /^[a-z][a-z0-9-]{0,31}$/

/**
 * Events: a workspace's happenings, `.axon/events/<kind>.jsonl`, one line
 * each, appended. Any kind a person or a script names; the shape is fixed.
 */
export function Events() {
    function file(workspace: string, kind: string): string {
        return local(workspace, "events", `${kind}.jsonl`)
    }

    return {
        /** Checked at the seam: a kind is a plain name, a label one line. */
        check(kind: string, label: string): Read<{ kind: string; label: string }> {
            if (!KIND.test(kind)) return { ok: false, reason: `"${kind}" isn't an event kind: lowercase letters, digits and -, starting with a letter (deploy, release, incident)` }
            const line = label.trim()
            if (line.includes("\n")) return { ok: false, reason: "an event's label is one line" }
            return { ok: true, value: { kind: kind, label: line } }
        },

        record(workspace: string, event: Event): void {
            appendFileSync(file(workspace, event.kind), `${JSON.stringify(event)}\n`)
        },

        /** Every event of a kind, oldest first. */
        read(workspace: string, kind: string): Event[] {
            const path = file(workspace, kind)
            if (!existsSync(path)) return []
            return readFileSync(path, "utf8").split("\n").filter(line => line.trim() !== "").map(line => JSON.parse(line) as Event)
        },

        /** The kinds this workspace has recorded. */
        kinds(workspace: string): string[] {
            const dir = local(workspace, "events")
            if (!existsSync(dir)) return []
            return readdirSync(dir).filter(name => name.endsWith(".jsonl")).map(name => name.slice(0, -".jsonl".length)).sort()
        },
    }
}

export type EventsT = ReturnType<typeof Events>
