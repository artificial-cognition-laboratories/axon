import type { Fault } from "../fault"

/**
 * What crosses between the daemon and a hosted weight's process. Structured
 * clone (Bun's "advanced" IPC), so typed arrays cross as they are.
 */

/** The runtimes a weight can be hosted with — each a factory in the host (`child.ts`). */
export type HostedRuntime = "kokoro" | "transformers"

export type Request =
    /** Build the runtime's adapter against the runtimes at `root`, and load `path` with it. */
    | { id: number; op: "load"; runtime: HostedRuntime; root: string; path: string }
    /** One transform of the loaded weight. */
    | { id: number; op: "call"; input: unknown }

/** A request without the id `Link` gives it. */
export type Ask = Request extends infer each ? (each extends Request ? Omit<each, "id"> : never) : never

export type Response =
    | { id: number; ok: true; value: unknown }
    | { id: number; ok: false; fault: Fault }

/** What a load answers: the weight's facts, without its functions. */
export type Loaded = { bytes: number; device?: "gpu" | "cpu"; deviceNote?: string }
