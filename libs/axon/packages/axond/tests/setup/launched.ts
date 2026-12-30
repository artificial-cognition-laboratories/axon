import type { AxonBlueprint } from "@arcforge/types"
import type { Launched } from "../../src/launcher/index"

/** The parts of a running agent a test does not care about, standing still. */
export function stand(input: { root: string; workspace?: string; mode?: "invocation" | "continuous" }) {
    return {
        root: input.root,
        workspace: input.workspace ?? input.root,
        pid: process.pid,
        tier: "none" as const,
        blueprint: { cognet: { mode: { kind: input.mode ?? "invocation" }, uses: { main: {} } }, env: { SECRET: "s" }, hostEnv: {} } as unknown as AxonBlueprint,
        record: { log: [], kernelLog: [], kernelFloor: 0, entries: [], commit: async () => {} },
        reload: async () => {},
        link: {
            request: async () => ({ ok: true }), ingest: async () => {}, interrupt: () => {}, prompts: async () => null,
            run: async () => ({ ok: true }), serve: async () => ({ port: 0 }),
        } as unknown as Launched["link"],
    }
}
