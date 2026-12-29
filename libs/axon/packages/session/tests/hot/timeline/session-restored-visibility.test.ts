import { describe, expect, test } from "bun:test"
import type { AxonSessionEventOf } from "@arcforge/types"
import { isVisible, resolveVerbosity } from "../../../src/timeline"

describe("session resume visibility", () => {
    test("keeps reconnect bookkeeping out of every transcript verbosity", () => {
        const restored: AxonSessionEventOf<"axon:session:restored"> = {
            type: "axon:session:restored",
            time: { ms: 1, seq: 1 },
            context: { agentId: "agent", sessionId: "session" },
            data: {},
        }
        for (const session of ["quiet", "normal", "verbose"] as const) {
            expect(isVisible(restored, resolveVerbosity({ session }))).toBe(false)
        }
    })
})
