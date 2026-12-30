import { workerPath } from "@arcforge/platform/packaged"
import type { LoadedWeight, ModelAdapter } from "../adapter"
import { Link } from "./link"
import type { HostedRuntime, Loaded } from "./protocol"

export type HostedOpts = {
    /** The adapter whose weights this hosts, as the daemon would use it in-process. */
    adapter: ModelAdapter
    /** Which runtime it is, by the name the host process builds it from. */
    runtime: HostedRuntime
    /** Where the optional runtimes are installed, for the host process to import them from. */
    root: string
    /** Which of the adapter's weights get a process; the rest load here, as before. */
    when(path: string): boolean
}

/**
 * Hosted — an adapter whose heavy weights each run in a process of their own.
 *
 * Claims what the adapter claims. A weight `when` selects is loaded by the
 * same adapter inside a child process (`child.ts`) and answered from there,
 * so its native work never holds the daemon's thread and two such weights —
 * a voice and a recogniser — run at the same time. The process lives as
 * long as the weight: unloading it ends the process, and a process that dies
 * fails every call to its weight, loudly.
 */
export function Hosted(opts: HostedOpts): ModelAdapter {
    return {
        runtime: opts.adapter.runtime,
        claims: path => opts.adapter.claims(path),

        async load(path: string): Promise<LoadedWeight> {
            if (!opts.when(path)) return opts.adapter.load(path)
            // `model-host.js` beside the bundle in a published install, the source file in the workspace.
            const host = Link({ name: path }).start([process.execPath, workerPath(import.meta.dir, "model-host.js", "child.ts")])
            let facts: Loaded
            try {
                facts = await host.send({ op: "load", runtime: opts.runtime, root: opts.root, path: path }) as Loaded
            } catch (cause) {
                host.stop()
                throw cause
            }
            const call = (input: unknown) => host.send({ op: "call", input: input })
            return {
                ...facts,
                engine: "transform",
                transform: call,
                run: call,
                async unload(): Promise<void> { host.stop() },
            }
        },
    }
}
