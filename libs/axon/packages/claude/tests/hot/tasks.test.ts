import { describe, expect, it } from "bun:test"
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import type { ConverseHappened } from "@arcforge/types"
import { Tasks } from "../../src/tasks"

/** What Claude waits on, and what goes on beside it — from messages in the shapes the real program sends. */

function claude() {
    const told: ConverseHappened[] = []
    let released = 0
    const tasks = Tasks({ tell: one => { told.push(one) }, release: async () => { released++; return true } })
    return {
        told: told, tasks: tasks,
        get released() { return released },
        hear: (message: unknown) => tasks.hear(message as SDKMessage),
        uses: (id: string, name = "Bash") => tasks.hear({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: id, name: name, input: {} }] } } as unknown as SDKMessage),
    }
}
const started = (id: string) => ({ type: "system", subtype: "task_started", task_id: "t", tool_use_id: id })
const answered = (id: string) => ({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: id, content: "" }] } })
const going = (...tasks: Array<{ ambient?: boolean; task_type?: string; description?: string }>) => ({ type: "system", subtype: "background_tasks_changed", tasks: tasks.map((task, at) => ({ task_id: `t${at}`, task_type: "local_bash", description: "bun test", ...task })) })

describe("putting what it waits on in the background", () => {
    it("lets a command go, once Claude has said it is one that can be", async () => {
        const one = claude()
        await one.uses("s1")
        await one.hear(started("s1"))
        expect(await one.tasks.background()).toBe(true)
        expect(one.released).toBe(1)
    })

    it("asked too early, lets it go as soon as it can be", async () => {
        const one = claude()
        await one.uses("s1")
        expect(await one.tasks.background()).toBe(true)
        expect(one.released).toBe(0)
        await one.hear(started("s1"))
        expect(one.released).toBe(1)
    })

    it("forgets it was asked when the command finishes first", async () => {
        const one = claude()
        await one.uses("s1")
        await one.tasks.background()
        await one.hear(answered("s1"))
        await one.uses("s2")
        await one.hear(started("s2"))
        expect(one.released).toBe(0)
    })

    it("has nothing to let go when it waits on nothing, or on a step that is no command", async () => {
        const one = claude()
        expect(await one.tasks.background()).toBe(false)
        await one.uses("s1", "Read")
        expect(await one.tasks.background()).toBe(false)
    })
})

describe("what goes on beside the conversation", () => {
    it("is told whenever it changes, with what each is, without what is no work", async () => {
        const one = claude()
        await one.hear(going({}, { ambient: true }))
        await one.hear(going({}))
        await one.hear(going({}, { task_type: "local_agent", description: "look through the tests" }))
        await one.hear(going())
        expect(one.told).toEqual([
            { kind: "background", running: 1, tasks: [{ id: "t0", kind: "command", about: "bun test" }] },
            { kind: "background", running: 2, tasks: [{ id: "t0", kind: "command", about: "bun test" }, { id: "t1", kind: "helper", about: "look through the tests" }] },
            { kind: "background", running: 0, tasks: [] },
        ])
    })

    it("is nothing once the process has gone", async () => {
        const one = claude()
        await one.hear(going({}))
        one.tasks.gone()
        expect(one.told.at(-1)).toEqual({ kind: "background", running: 0, tasks: [] })
    })
})
