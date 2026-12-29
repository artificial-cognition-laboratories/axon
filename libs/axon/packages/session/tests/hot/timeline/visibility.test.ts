import type { AxonEntry } from "@arcforge/types"
import { hasMatchingSessionError, isEntryVisible, isKernelVisible, resolveVerbosity } from "../../../src/timeline"
import type { AxonKernelEvent, AxonSessionEvent } from "@arcforge/types"
import { describe, it, expect } from "bun:test"

const hotReloadMessage = {
    id: "system-1",
    type: "axon:system:message",
    time: { ms: 0, seq: 0 },
    context: { agentId: "agent", sessionId: "session" },
    data: { type: "hot-reload", lang: "txt", content: "reloaded" },
} as AxonEntry

const output = {
    id: "output-1",
    type: "cognet:output:text",
    time: { ms: 0, seq: 1 },
    context: { agentId: "agent", sessionId: "session" },
    // `channel` is required — it is the reply's address, and the renderer
    // routes on it. Omitting it built an entry shape the runtime never emits.
    data: { channel: "reply", content: "hello" },
} as AxonEntry

describe("timeline verbosity", () => {
    it("keeps failed kernel telemetry out of the normal chat timeline", () => {
        const failed = {
            id: "kernel-1",
            type: "kernel:engine:failed",
            time: { ms: 0, seq: 2 },
            context: { agentId: "agent", sessionId: "session" },
            data: { attempts: 1, fault: { message: "Unauthorized" } },
        } as unknown as AxonKernelEvent

        expect(isKernelVisible(failed, resolveVerbosity(undefined))).toBe(false)
        expect(isKernelVisible(failed, resolveVerbosity({ kernel: true }))).toBe(true)
    })

    it("hides the hot-reload system message — reload-event.vue already renders the human-facing summary", () => {
        expect(isEntryVisible(hotReloadMessage, resolveVerbosity(undefined))).toBe(false)
    })

    it("shows ordinary entry content", () => {
        expect(isEntryVisible(output, resolveVerbosity(undefined))).toBe(true)
    })

    it("recognizes a send rejection already persisted as the canonical session error", () => {
        const live = Object.assign(new Error("Unauthorized: invalid or expired token"), {
            code: "AX-KERNEL-008",
            isAxonError: true,
        })
        const events = [{
            id: "error-1",
            type: "axon:error",
            time: { ms: 0, seq: 3 },
            context: { agentId: "agent", sessionId: "session" },
            data: { error: { isAxonError: true, code: "AX-KERNEL-008", message: live.message } },
        }] as unknown as AxonSessionEvent[]

        expect(hasMatchingSessionError(events, live)).toBe(true)
        expect(hasMatchingSessionError(events, new Error("different failure"))).toBe(false)
    })
})
