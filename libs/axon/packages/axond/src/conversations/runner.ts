import type { AgentRunner } from "@arcforge/platform/build/runtime"
import type { AxonDaemonT } from "../client"
import { Attached } from "./attached"

/** Runner — the machine's daemon, as what runs a surface's agents: the surface comes and goes, the agent stays. */
export function Runner(opts: { daemon: Pick<AxonDaemonT, "conversations"> }): AgentRunner {
    return {
        open: input => Attached({ ...input, daemon: opts.daemon }),

        async undisturbed(root, work, options) {
            const done = new AbortController()
            const held = opts.daemon.conversations.undisturbed({ root: root, selfReloads: options?.selfReloads === true }, done.signal)
            try {
                await held.next()
                return await work()
            } finally {
                done.abort()
                await held.return(undefined)
            }
        },
    }
}
