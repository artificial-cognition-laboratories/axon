import { join } from "node:path"
import { Frame } from "../../frame"
import { cognetIdentity, SCHEMA_DIR } from "./bundle"
import { CognetConfigFile } from "./config"
import { Schema } from "./schema"

/**
 * Declared — a standalone cognet's schemas, compiled into its own frame.
 *
 * An agent compiles a cognet's schemas along with its brain. A cognet that is
 * prepared by itself has no agent and builds no brain, but its source is still
 * written against the types and components it declares.
 */
export function Declared(opts: { root: string }) {
    const { root } = opts
    const out = Frame({ root: root, kind: "cognet" }).path("cognet")

    return {
        async generate(): Promise<void> {
            const { name } = await cognetIdentity({ sourceDir: root, agentRoot: root })
            const uses = CognetConfigFile({ sourceDir: root }).read()?.uses ?? {}
            await Schema({ sourceDir: root, agentRoot: root, cognet: name, uses: uses, out: join(out, SCHEMA_DIR), rust: null, stage: join(out, ".schema") }).generate()
        },
    }
}
