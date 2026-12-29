import { Axon } from "@arcforge/core"
import { Blueprint } from "@arcforge/platform/build/blueprint"
import { Serve } from "./serve"

type BootOpts = {
    /** Directory the runtime scans — source lands here, sessions are written here. */
    agentRoot: string
    /** Port to serve the agent on. */
    port: number
}

/**
 * Boot — the self-host container lifecycle. Pure composition:
 *
 *   Blueprint→ scan agentRoot into a blueprint (throws AX-BLUEPRINT-003 when
 *              there is no agent there — the image was built without it)
 *   Axon     → boot the real, container-oblivious runtime (native local fs)
 *   Serve    → bind the port, own the process lifecycle
 *
 * The runtime never knows it is in a container — it scans a folder and serves.
 * Boot fails loudly at each step: a container that can't scan or boot must NOT
 * report itself ready — the port only opens after Axon() is fully up.
 */
export async function Boot(opts: BootOpts): Promise<{ port: number; stop: () => Promise<void> }> {
    const { blueprint } = await Blueprint({ root: opts.agentRoot }).load()
    const runtime = await Axon({ blueprint })

    return Serve({ runtime, port: opts.port })
}
