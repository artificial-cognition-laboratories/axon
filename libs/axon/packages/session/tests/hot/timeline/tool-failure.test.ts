import { isVisible, resolveVerbosity } from "../../../src/timeline"
import type { AxonSessionEvent } from "@arcforge/types"
import { describe, it, expect } from "bun:test"

/**
 * A failing tool call must not also produce a session-level error card.
 *
 * The failure is committed TWICE: as `process:cmd:failed` (kernel telemetry,
 * which drives the tool-call row's error state and prints the message under
 * the call) and as `axon:error` in the human log — same code, same message,
 * same commandId. The second rendered as a free-floating red `AX-CAPSULE-018`
 * card, detached from the call it belonged to and saying less than the row
 * already said.
 */

function sessionError(input: { code: string; message: string; commandId?: string; severity?: string }): AxonSessionEvent {
    return {
        id: "err-1",
        type: "axon:error",
        time: { ms: 0, seq: 1 },
        context: { agentId: "agent", sessionId: "session" },
        data: {
            error: {
                isAxonError: true,
                code: input.code,
                message: input.message,
                severity: input.severity ?? "degraded",
                source: "capsule",
                context: input.commandId ? { commandId: input.commandId } : {},
            },
        },
    } as unknown as AxonSessionEvent
}

const normal = resolveVerbosity({ session: "normal" })
const quiet = resolveVerbosity({ session: "quiet" })
const verbose = resolveVerbosity({ session: "verbose" })

describe("tool-call failures in the timeline", () => {
    it("hides the duplicate error card for a failed tool call", () => {
        // The exact event from the reported bug: a read of a file that does
        // not exist, already rendered under its own tool-call row.
        const event = sessionError({
            code: "AX-CAPSULE-018",
            message: "ENOENT: no such file or directory, open 'axon.config.ts'",
            commandId: "019fdd41-1a97-7003-897b-3f9416a56791",
        })

        expect(isVisible(event, normal)).toBe(false)
    })

    it("hides it at quiet too", () => {
        const event = sessionError({ code: "AX-CAPSULE-018", message: "boom", commandId: "cmd-1" })
        expect(isVisible(event, quiet)).toBe(false)
    })

    it("still shows it at verbose — a duplicate, not noise", () => {
        // Someone who asked to see everything should get both halves; this is
        // the one view where seeing the pair is the point.
        const event = sessionError({ code: "AX-CAPSULE-018", message: "boom", commandId: "cmd-1" })
        expect(isVisible(event, verbose)).toBe(true)
    })

    it("hides a DEGRADED failure even with no owning command row", () => {
        // `commandId` answers "is this already drawn somewhere else". Severity
        // answers the prior question — "did anything actually stop" — and a
        // degraded failure by definition did not: the operation failed and the
        // system carried on.
        //
        // This used to assert the opposite, on the reasoning that an error
        // with no row would otherwise be lost entirely. True, and not the
        // point: a full-width red incident card for something the runtime
        // absorbed reads as "your agent is broken" when it is not. It is still
        // durable in the session log, and still shown at `verbose`.
        //
        // Not hypothetical — the in-process capsule path commits exactly this
        // shape today, tagging its context `id` where the subprocess path
        // tags `commandId`, so the same failure leaked on one path and not
        // the other.
        const event = sessionError({ code: "AX-CAPSULE-018", message: "boom" })
        expect(isVisible(event, normal)).toBe(false)
        expect(isVisible(event, verbose)).toBe(true)
    })

    it("shows a FATAL error with no owning command row", () => {
        // The other half, and the one that matters most: work stopped. A
        // capsule that could not boot, an engine that refused the key — the
        // user has to know, and no tool-call row will tell them.
        const event = sessionError({ code: "AX-KERNEL-008", message: "engine unauthorized", severity: "fatal" })
        expect(isVisible(event, normal)).toBe(true)
        expect(isVisible(event, quiet)).toBe(true)
    })

    it("does not suppress a non-error event that happens to carry a commandId", () => {
        const event = {
            id: "evt-1",
            type: "axon:session:opened",
            time: { ms: 0, seq: 1 },
            context: { agentId: "agent", sessionId: "session" },
            data: { error: { context: { commandId: "cmd-1" } } },
        } as unknown as AxonSessionEvent

        // Only `axon:error` is a candidate for suppression — everything else
        // keeps whatever level it already had.
        expect(isVisible(event, verbose)).toBe(true)
    })

    it("tolerates a malformed error payload rather than throwing", () => {
        // These arrive off the wire and out of JSONL, so the shape is not
        // guaranteed. A missing or wrongly-typed context must read as "not a
        // tool failure", never as a crash in the timeline filter.
        const shapes = [
            { error: null },
            { error: "a string" },
            { error: { context: null } },
            { error: { context: "nope" } },
            { error: { context: { commandId: 42 } } },
            {},
        ]

        for (const data of shapes) {
            const event = {
                id: "err-x",
                type: "axon:error",
                time: { ms: 0, seq: 1 },
                context: { agentId: "agent", sessionId: "session" },
                data,
            } as unknown as AxonSessionEvent

            expect(isVisible(event, normal)).toBe(true)
        }
    })
})
