import { describe, expect, it } from "bun:test"
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import type { ConverseHappened } from "@arcforge/types"
import { Installed } from "../../src"
import { Outbox } from "../../src/outbox"
import { Told } from "../../src/told"

/** What Claude says, as what happened — from messages in the shapes the real program sends. */

function conversation() {
    const told: ConverseHappened[] = []
    const outbox = Outbox()
    const claude = Told({ tell: one => { told.push(one) }, ours: "mcp__axon__run", outbox: outbox, resumed: false })
    const sent = outbox.messages()
    return {
        told: told, outbox: outbox, claude: claude,
        /** Say something; the id it went out under. */
        async say(text: string): Promise<string> {
            outbox.say(text)
            return (await sent.next()).value!.uuid!
        },
        hear: (message: unknown) => claude.hear(message as SDKMessage),
        ends: () => told.filter(one => one.kind === "ended"),
    }
}

const USAGE = { input_tokens: 2, cache_read_input_tokens: 10, cache_creation_input_tokens: 5, output_tokens: 7 }
const result = (over: Record<string, unknown> = {}) => ({ type: "result", subtype: "success", is_error: false, result: "ok", usage: USAGE, modelUsage: { haiku: { contextWindow: 200_000 } }, ...over })
const assistant = (content: unknown[], over: Record<string, unknown> = {}) => ({ type: "assistant", uuid: "a1", parent_tool_use_id: null, message: { content: content }, ...over })

describe("a turn", () => {
    it("ends once it has answered everything said, though a message missed the first reply", async () => {
        const one = conversation()
        const first = await one.say("one")
        const second = await one.say("two")
        one.hear(result({ user_message_uuids: [first] }))
        expect(one.ends()).toEqual([])
        one.hear(result({ user_message_uuids: [second] }))
        expect(one.ends()).toEqual([{ kind: "ended", why: "done" }])
    })

    it("ends interrupted when it was stopped, whatever error the program calls that", async () => {
        const one = conversation()
        const first = await one.say("count")
        one.claude.stopping()
        one.hear(result({ subtype: "error_during_execution", is_error: true, errors: ["[ede_diagnostic]"], user_message_uuids: [first] }))
        expect(one.ends()).toEqual([{ kind: "ended", why: "interrupted" }])
        expect(one.outbox.owed).toBe(false)
    })

    it("says what the person can do when Claude is not signed in", async () => {
        const one = conversation()
        const first = await one.say("hi")
        one.hear(assistant([{ type: "text", text: "Please run /login" }], { error: "authentication_failed" }))
        one.hear(result({ is_error: true, result: "Please run /login", user_message_uuids: [first] }))
        expect(one.ends()).toMatchObject([{ why: "failed", text: expect.stringContaining("Run `claude` in a terminal and sign in") }])
    })

    it("names a spent allowance as one, in Claude's own words", async () => {
        const said = "You've hit your 5-hour limit · resets 10pm (Europe/London)"
        const one = conversation()
        const first = await one.say("hi")
        one.hear(assistant([{ type: "text", text: said }], { error: "rate_limit" }))
        // It says when there is more only after the message that failed.
        one.hear({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1798754400, rateLimitType: "five_hour" } })
        one.hear(result({ is_error: true, result: said, user_message_uuids: [first] }))
        expect(one.ends()).toMatchObject([{ why: "failed", text: said, fault: { code: "ALLOWANCE", message: said, provider: "claude", retryable: false, resetsAt: 1798754400_000 } }])
    })

    it("does not call being hurried a spent allowance", async () => {
        const one = conversation()
        await one.say("hi")
        one.hear({ type: "rate_limit_event", rate_limit_info: { status: "allowed", resetsAt: 1798754400 } })
        one.hear(assistant([{ type: "text", text: "slow down" }], { error: "rate_limit" }))
        one.hear(result({ is_error: true, result: "slow down" }))
        expect(one.ends()).toMatchObject([{ fault: { code: "RATE_LIMIT", retryable: true } }])
    })

    it("fails when the program goes away in the middle of it, and says nothing when it was at rest", async () => {
        const resting = conversation()
        resting.claude.gone("exited with code 1")
        expect(resting.told).toEqual([])
        expect(resting.claude.ended).toBe("exited with code 1")

        const one = conversation()
        await one.say("hi")
        one.claude.gone("exited with code 1")
        expect(one.ends()).toEqual([{ kind: "ended", why: "failed", text: "exited with code 1" }])
    })
})

describe("a turn nobody asked for", () => {
    const finished = { type: "system", subtype: "task_notification", status: "completed", summary: "Background command finished" }

    it("is told as one Claude began, saying what about", async () => {
        const one = conversation()
        one.hear(finished)
        expect(one.claude.turning).toBe(false)
        one.hear(assistant([{ type: "text", text: "It is done." }]))
        expect(one.claude.turning).toBe(true)
        one.hear(result({ origin: { kind: "task-notification" } }))
        expect(one.told.filter(told => told.kind !== "usage")).toEqual([{ kind: "began", text: "Background command finished" }, { kind: "ended", why: "done", mark: "a1" }])
        expect(one.claude.turning).toBe(false)
    })

    it("does not answer for what was said in the middle of it", async () => {
        const one = conversation()
        one.hear(assistant([{ type: "text", text: "It is done." }]))
        const said = await one.say("and now?")
        one.hear(result({ origin: { kind: "task-notification" } }))
        expect(one.ends()).toEqual([])
        one.hear(result({ user_message_uuids: [said] }))
        expect(one.ends()).toHaveLength(1)
    })
})

describe("what it does", () => {
    it("tells its own steps with their input and answer, and leaves ours to the run it asked for", async () => {
        const one = conversation()
        await one.say("go")
        one.hear(assistant([
            { type: "tool_use", id: "s1", name: "Bash", input: { command: "ls" } },
            { type: "tool_use", id: "s2", name: "mcp__axon__run", input: { code: "1" } },
        ]))
        one.hear({ type: "user", uuid: "u1", parent_tool_use_id: null, message: { content: [
            { type: "tool_result", tool_use_id: "s1", content: [{ type: "text", text: "a b" }] },
            { type: "tool_result", tool_use_id: "s2", content: "1" },
        ] } })
        expect(one.told).toEqual([
            { kind: "step", step: "s1", tool: "Bash", activity: "proc:exec", data: "{\"command\":\"ls\"}" },
            { kind: "result", step: "s1", ok: true, text: "a b" },
        ])
    })

    it("keeps a helper's steps under the step that started it, and its words to itself", async () => {
        const one = conversation()
        await one.say("go")
        one.hear({ type: "stream_event", parent_tool_use_id: "s1", event: { type: "content_block_delta", delta: { type: "text_delta", text: "inner" } } })
        one.hear(assistant([{ type: "tool_use", id: "s2", name: "Read", input: { file_path: "/a", offset: 5, limit: 10 } }], { parent_tool_use_id: "s1" }))
        expect(one.told).toEqual([{ kind: "step", step: "s2", tool: "Read", activity: "file:read", data: "{\"path\":\"/a\",\"range\":[5,14]}", within: "s1" }])
        expect(one.claude.last).toBeNull()
    })

    it("says nothing of what a step of its own bookkeeping does, and names a tool it has never heard of", async () => {
        const one = conversation()
        await one.say("go")
        one.hear(assistant([{ type: "tool_use", id: "s1", name: "TodoWrite", input: { todos: [] } }, { type: "tool_use", id: "s2", name: "mcp__linear__create_issue", input: {} }]))
        expect(one.told).toEqual([
            { kind: "step", step: "s1", tool: "TodoWrite" },
            { kind: "step", step: "s2", tool: "mcp__linear__create_issue", activity: "note", data: "{\"text\":\"Used create issue from linear\"}" },
        ])
    })

    it("cuts a very long answer short, and says by how much", async () => {
        const one = conversation()
        await one.say("go")
        one.hear({ type: "user", uuid: "u1", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "s1", content: "x".repeat(40_000) }] } })
        expect(one.told[0]!.text).toEndWith("8000 more characters")
    })

    it("counts what the conversation holds from the latest request, not the whole turn's", async () => {
        const one = conversation()
        await one.say("go")
        one.hear({ type: "stream_event", parent_tool_use_id: null, event: { type: "message_start", message: { usage: { input_tokens: 1, cache_read_input_tokens: 90, cache_creation_input_tokens: 9 } } } })
        one.hear(result())
        expect(one.told[0]).toEqual({ kind: "usage", usage: { input: 17, output: 7, held: 100, window: 200_000 } })
    })
})

describe("the program it runs", () => {
    it("is started as nobody's child, without our secrets, and found where its installer puts it", () => {
        const { env } = Installed({ env: { PATH: "/bin", HOME: "/h", CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "x", AXON_API_KEY: "secret", CLAUDE_CONFIG_DIR: "/mine", ANTHROPIC_API_KEY: "theirs" } })
        expect(env).toMatchObject({ HOME: "/h", CLAUDE_CONFIG_DIR: "/mine", ANTHROPIC_API_KEY: "theirs" })
        expect(Object.keys(env)).not.toContain("CLAUDECODE")
        expect(Object.keys(env)).not.toContain("CLAUDE_CODE_SESSION_ID")
        expect(Object.keys(env)).not.toContain("AXON_API_KEY")
        expect(env.PATH).toStartWith("/bin:")
        expect(env.PATH).toContain("/.local/bin")
    })
})

describe("summing up", () => {
    it("is told when Claude begins it, once, and when it is done, with how much it held either side", async () => {
        const one = conversation()
        await one.say("go on")
        one.hear({ type: "system", subtype: "status", status: "compacting" })
        one.hear({ type: "system", subtype: "status", status: "compacting" })
        one.hear({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", pre_tokens: 180_000, post_tokens: 24_000 } })
        expect(one.told.filter(told => told.kind === "compacting" || told.kind === "compacted")).toEqual([
            { kind: "compacting" },
            { kind: "compacted", before: 180_000, after: 24_000 },
        ])
    })
})

describe("something said while Claude works", () => {
    it("is said once Claude takes it in, not when it is sent, and after what came before it", async () => {
        const one = conversation()
        const first = await one.say("run it")
        one.claude.sent(first, "a")
        one.hear({ type: "command_lifecycle", command_uuid: first, state: "started" })
        one.hear(assistant([{ type: "tool_use", id: "t1", name: "Bash", input: { command: "sleep 6" } }], { uuid: "a1" }))
        const second = await one.say("and 2+2?")
        one.claude.sent(second, "b")
        expect(one.told.filter(told => told.kind === "said")).toEqual([{ kind: "said", ref: "a", mark: "start" }])
        one.hear({ type: "user", uuid: "u1", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "done" }] } })
        one.hear({ type: "system", subtype: "status", status: "requesting", user_message_uuids: [first, second] })
        expect(one.told.filter(told => told.kind === "said")).toEqual([{ kind: "said", ref: "a", mark: "start" }, { kind: "said", ref: "b", mark: "u1" }])
    })

    it("from a Claude that never says what it took in, is said when the turn ends", async () => {
        const one = conversation()
        const first = await one.say("hi")
        one.claude.sent(first, "a")
        one.hear(result({}))
        expect(one.told.map(told => told.kind)).toEqual(["said", "usage", "ended"])
    })
})

