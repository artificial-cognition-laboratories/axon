import { describe, it, expect } from "bun:test"
import { foldScripts, foldTimeline } from "../../../src/timeline"
import type { AxonSessionEvent } from "@arcforge/types"

/**
 * `Script("name")` is a MARKER, not a container.
 *
 * A script is a layer over the agent, not a block that owns it. The lines it
 * printed, the wakes it triggered and the agent's replies are ordinary session
 * events and render natively at top level, in seq order — exactly as they
 * would have without a script. The only thing the marker adds is provenance:
 * otherwise the agent appears to start working on its own.
 *
 * An earlier version folded logs and a `⎿ done` INTO the row, which made a
 * script read like a tool call. That was wrong in a way worth pinning: a
 * script's output is the SESSION's output, and nesting it invents a hierarchy
 * the runtime does not have.
 */

function event(type: string, data: Record<string, unknown>, seq: number): AxonSessionEvent {
    return {
        id: `e-${seq}`,
        type,
        time: { ms: seq * 1000, seq },
        context: { agentId: "agent", sessionId: "session" },
        data,
    } as unknown as AxonSessionEvent
}

const kinds = (items: ReturnType<typeof foldScripts>) => items.map(i => i.kind)

describe("script fold", () => {
    it("turns :start into one marker row", () => {
        const items = foldScripts(foldTimeline([
            event("axon:script:start", { id: "s1", name: "fix", args: {} }, 1),
        ], []))

        expect(items).toHaveLength(1)
        expect(items[0]).toMatchObject({ kind: "script", name: "fix", id: "s1" })
    })

    it("leaves script logs as ordinary session events", () => {
        // They render natively — `session-event.vue` gives them the `:` prefix
        // that marks system OUTPUT. Folding them into the marker would make a
        // script own output that belongs to the session.
        const items = foldScripts(foldTimeline([
            event("axon:script:start", { id: "s1", name: "fix", args: {} }, 1),
            event("axon:script:log", { id: "s1", level: "log", content: "phase one" }, 2),
        ], []))

        expect(kinds(items)).toEqual(["script", "session"])
    })

    it("draws nothing for the closing halves", () => {
        // Durable on the record — the flame graph reads them to close the
        // bracket — but a "done" row under a script that already printed its
        // own results is noise.
        const items = foldScripts(foldTimeline([
            event("axon:script:start", { id: "s1", name: "fix", args: {} }, 1),
            event("axon:script:complete", { id: "s1", durationMs: 1200 }, 5),
        ], []))

        expect(kinds(items)).toEqual(["script"])
    })

    it("keeps a failure row so its structured cause remains visible", () => {
        const items = foldScripts(foldTimeline([
            event("axon:script:start", { id: "s1", name: "fix", args: {} }, 1),
            event("axon:script:failed", { id: "s1", durationMs: 5, error: { message: "boom" } }, 2),
        ], []))

        expect(kinds(items)).toEqual(["script", "session"])
    })

    it("keeps everything else in seq order around the marker", () => {
        // The property the whole design rests on: a script's turns are the
        // conversation's turns, sitting where they happened.
        const items = foldScripts(foldTimeline([
            event("axon:script:start", { id: "s1", name: "fix", args: {} }, 1),
            event("axon:reload:start", {}, 2),
            event("axon:script:log", { id: "s1", level: "log", content: "x" }, 3),
        ], []))

        expect(kinds(items)).toEqual(["script", "session", "session"])
    })

    it("marks each concurrent run separately", () => {
        const items = foldScripts(foldTimeline([
            event("axon:script:start", { id: "a", name: "one", args: {} }, 1),
            event("axon:script:start", { id: "b", name: "two", args: {} }, 2),
        ], []))

        expect(items.map(i => (i as { name?: string }).name)).toEqual(["one", "two"])
    })
})
