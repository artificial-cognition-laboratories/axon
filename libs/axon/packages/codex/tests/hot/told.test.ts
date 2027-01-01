import { describe, expect, test } from "bun:test"
import type { ConverseHappened } from "@arcforge/types"
import { asked, changed } from "../../src/steps"
import { Told } from "../../src/told"

function hearing() {
    const said: ConverseHappened[] = []
    const told = Told({ tell: happened => { said.push(happened) } })
    const turn = (id: string, status = "completed") => ({ turn: { id: id, status: status, error: null } })
    return { said: said, told: told, turn: turn }
}

describe("what a step is, to a policy", () => {
    test("a patch is each file it touches, moved ones at both ends", () => {
        const patch = "*** Begin Patch\n*** Add File: a.txt\n+x\n*** Update File: /etc/b\n*** Move to: ../c\n@@\n-1\n+2\n*** End Patch"
        expect(asked("s", "apply_patch", { command: patch }, "/w/d").map(step => step.input.file_path)).toEqual(["/w/d/a.txt", "/etc/b", "/w/c"])
    })

    test("a patch that names nothing readable is still judged, as itself", () => {
        expect(asked("s", "apply_patch", { command: "?" }, "/w")).toEqual([{ id: "s", tool: "apply_patch", input: { command: "?" } }])
    })

    test("a search is a search, and an opened page is a fetch", () => {
        expect(asked("s", "webrun", { search_query: [{ q: "one" }, { q: "two" }] }, "/w")).toEqual([{ id: "s", tool: "WebSearch", input: { query: "one, two" } }])
        expect(asked("s", "webrun", { open: [{ ref_id: "https://a.b" }] }, "/w")).toEqual([{ id: "s:0", tool: "WebFetch", input: { url: "https://a.b" } }])
    })

    test("an edit is told by its two sides", () => {
        expect(changed({ path: "/a", kind: { type: "update", move_path: null }, diff: "@@ -1,2 +1,2 @@\n same\n-old\n+new" })).toEqual({ activity: "file:patch", data: { path: "/a", before: "same\nold", after: "same\nnew" } })
    })
})

describe("when a turn is over", () => {
    test("the end of the turn that took a message in is told, even heard before we know it did", async () => {
        const { said, told, turn } = hearing()
        await told.sending(async () => {
            told.hear("turn/started", turn("a"))
            told.hear("turn/completed", turn("a"))
            expect(said).toEqual([])
            return "a"
        })
        expect(said).toEqual([{ kind: "ended", why: "done", mark: "a" }])
        expect(told.turn).toBeNull()
    })

    test("a message that just missed one turn begins another, and only that one's end is the end", async () => {
        const { said, told, turn } = hearing()
        await told.sending(async () => "a")
        await told.sending(async () => {
            told.hear("turn/completed", turn("a"))
            return "b"
        })
        expect(said).toEqual([])
        expect(told.turn).toBe("b")
        told.hear("turn/completed", turn("b", "interrupted"))
        expect(said).toEqual([{ kind: "ended", why: "interrupted", mark: "b" }])
    })

    test("a message that could not be sent ends in failure, and so does a program that stops", async () => {
        const one = hearing()
        await one.told.sending(async () => { throw new Error("no such model") })
        expect(one.said).toEqual([{ kind: "ended", why: "failed", text: "no such model" }])

        const two = hearing()
        await two.told.sending(async () => "a")
        two.told.stopped("Codex stopped")
        expect(two.said).toEqual([{ kind: "ended", why: "failed", text: "Codex stopped" }])
        expect(two.told.gone).toBe("Codex stopped")
    })

    test("a spent allowance is named as one, with when there is more", () => {
        const { said, told } = hearing()
        told.hear("turn/started", { turn: { id: "a" } })
        told.hear("account/rateLimits/updated", { rateLimits: { primary: { usedPercent: 100, resetsAt: 1000 }, secondary: { usedPercent: 40, resetsAt: 9000 } } })
        told.hear("account/rateLimits/updated", { rateLimits: { primary: null, secondary: null } })
        told.hear("turn/completed", { turn: { id: "a", status: "failed", error: { message: "You've hit your usage limit.", codexErrorInfo: "usageLimitExceeded" } } })
        expect(said).toMatchObject([{ why: "failed", text: "You've hit your usage limit.", fault: { code: "ALLOWANCE", resetsAt: 1000_000 } }])
    })
})
