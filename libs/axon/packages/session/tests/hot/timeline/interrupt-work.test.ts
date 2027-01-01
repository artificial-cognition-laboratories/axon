import { describe, expect, test } from "bun:test"
import type { AxonEntry, AxonEntryOf, AxonKernelEventOf } from "@arcforge/types"
import { IncrementalTimeline } from "../../../src/timeline"
import { resolveVerbosity } from "../../../src/timeline"

const context = { agentId: "a", sessionId: "s", runId: "r" }
describe("work after an interrupt", () => {
    test("an interrupted managed process stops spinning even while the next run is active", () => {
        const action: AxonEntryOf<"cognet:action:typescript"> = {
            type: "cognet:action:typescript", time: { ms: 1, seq: 1 }, context,
            data: { id: "cmd", content: "process.spawn('arc deploy axon')" },
        }
        const entries: AxonEntry[] = [action]
        const activity: AxonKernelEventOf<"process:activity"> = {
            type: "process:activity", time: { ms: 2, seq: 2 }, context,
            data: { commandId: "cmd", id: "proc", activity: "proc:spawn", phase: "declared", data: { command: "arc deploy axon" } },
        }
        const kernelEvents = [activity]
        const timeline = IncrementalTimeline()
        const input = { entries, events: [], kernelEvents, verbosity: resolveVerbosity(undefined), turnTimings: [], idle: false, ended: false, windowSize: 20 }

        const live = timeline.items(input)
        expect(live.find(item => item.kind === "work")).toMatchObject({ hasPendingActivity: true })

        const interrupt: AxonEntryOf<"axon:interrupt"> = {
            type: "axon:interrupt", time: { ms: 3, seq: 3 }, context,
            data: { reason: "user" },
        }
        entries.push(interrupt)
        const stopped = timeline.items(input)
        const work = stopped.find(item => item.kind === "work")
        expect(work).toMatchObject({ hasPendingActivity: false, calls: [{ interrupted: true }] })
        if (work?.kind !== "work") throw new Error("missing work row")
        expect(work.activities[0]).toMatchObject({ phase: "failed", error: "interrupted" })
    })
})
