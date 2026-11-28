import { appendFileSync, existsSync, readFileSync } from "node:fs"
import { local } from "../local"
import type { VitalName } from "./catalogue"

/** One measurement: the whole workspace's value, and the same by path. */
export type Point = {
    at: string
    /** The control and run that measured it. */
    control: string
    run: string
    value: number
    by: Record<string, number>
}

/**
 * Series: each vital's measurements over time, `.axon/vitals/<name>.jsonl`,
 * one line a write. Append-only, so a trend is a read and a report over a
 * month is the same file.
 */
export const series = {
    append(workspace: string, name: VitalName, point: Point): void {
        appendFileSync(local(workspace, "vitals", `${name}.jsonl`), `${JSON.stringify(point)}\n`)
    },

    read(workspace: string, name: VitalName): Point[] {
        const path = local(workspace, "vitals", `${name}.jsonl`)
        if (!existsSync(path)) return []
        return readFileSync(path, "utf8").split("\n").filter(line => line.trim() !== "").map(line => JSON.parse(line) as Point)
    },
}
