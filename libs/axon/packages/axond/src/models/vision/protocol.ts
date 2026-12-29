import type { Fault } from "../fault"
import type { Device } from "./types"

/**
 * What crosses between the daemon's thread and a vision worker. Everything
 * here survives structured clone: a failure becomes a fault that the other
 * side revives into the same error.
 */

/** The image tasks a worker can load. */
export type TaskName = "image-feature-extraction" | "mask-generation" | "depth-estimation"

export type Request =
    /** Import the library at `library` if this worker has not, load the weight, and answer with its handle. */
    | { id: number; op: "load"; library: string; task: TaskName; path: string; device: Device }
    | { id: number; op: "call"; handle: number; input: unknown }
    /** Release the weight. The worker stays: it serves every weight. */
    | { id: number; op: "dispose"; handle: number }

/** A request without the id `Calls` gives it. */
export type Ask = Request extends infer each ? (each extends Request ? Omit<each, "id"> : never) : never

export type Response =
    | { id: number; ok: true; value: unknown }
    | { id: number; ok: false; fault: Fault }

export { fault, type Fault } from "../fault"
