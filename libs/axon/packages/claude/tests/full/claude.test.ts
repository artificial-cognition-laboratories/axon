import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AxonConverseDriver, ConverseBrief, ConverseConversation, ConverseHappened, ConverseHost, ConverseStep, ConverseVerdict } from "@arcforge/types"
import { ClaudeProvider } from "../../src"

/**
 * The real program, signed in as whoever runs this. It spends a little of
 * their plan — the smallest model, a few words a turn — so it runs only when
 * asked for: AXON_TEST_CLAUDE=1.
 */
const asked = process.env.AXON_TEST_CLAUDE === "1"
const TURN_MS = 60_000

describe.skipIf(!asked)("Claude, as installed", () => {
    let cwd: string
    let driver: AxonConverseDriver

    beforeAll(async () => {
        cwd = await mkdtemp(join(tmpdir(), "axon-claude-"))
        const provider = ClaudeProvider()
        const offered = await provider.catalogue()
        const small = offered.find(one => one.id.includes("haiku"))
        if (!small) throw new Error(`no Haiku among ${offered.map(one => one.id).join(", ")}`)
        expect(small).toMatchObject({ provider: "claude", type: "converse", steers: true })
        driver = provider.create(small) as AxonConverseDriver
    })
    afterAll(async () => { await rm(cwd, { recursive: true, force: true }) })

    /** A conversation, and everything it told. Runs are answered with 42. */
    async function talk(brief: Partial<ConverseBrief> = {}, given: { tools?: boolean; allow?: (step: ConverseStep) => ConverseVerdict } = {}) {
        const told: ConverseHappened[] = []
        const steps: ConverseStep[] = []
        const host: ConverseHost = {
            cwd: cwd, tools: given.tools ?? true, effort: () => "low",
            allow: async step => { steps.push(step); return given.allow?.(step) ?? { allow: true } },
        }
        let conversation: ConverseConversation | null = null
        conversation = await driver.open({ instructions: "Answer in as few words as possible.", past: { entries: () => [], missed: [] }, ...brief }, host, happened => {
            told.push(happened)
            if (happened.kind === "run") void conversation!.answer({ step: happened.step!, ok: true, text: "42" })
        })
        const open = conversation
        return {
            conversation: open, told: told, steps: steps,
            async turn(text: string): Promise<{ words: string; ended: ConverseHappened; mark: string | undefined }> {
                const from = told.length
                await open.say({ text: text })
                const ended = await until(() => told.slice(from).find(one => one.kind === "ended"))
                const said = told.slice(from)
                return { words: said.filter(one => one.kind === "text").map(one => one.text).join(""), ended: ended, mark: said.find(one => one.kind === "said")?.mark }
            },
        }
    }

    it("answers, takes a step the machine allows, and is refused one it does not", async () => {
        const one = await talk({}, { allow: step => step.tool === "Bash" ? { allow: false, reason: "Not on this machine." } : { allow: true } })
        const wrote = await one.turn("Use your Write tool to create note.txt in the current folder containing exactly: hello. Then say done.")
        expect(wrote.ended).toMatchObject({ why: "done" })
        expect((await readFile(join(cwd, "note.txt"), "utf8")).trim()).toBe("hello")
        expect(one.told.some(happened => happened.kind === "step" && happened.tool === "Write")).toBe(true)
        expect(one.told.some(happened => happened.kind === "result" && happened.ok)).toBe(true)
        const usage = one.told.findLast(happened => happened.kind === "usage")!.usage!
        expect(usage.window).toBeGreaterThan(100_000)
        expect(usage.held).toBeGreaterThan(0)
        await one.turn("Use your Bash tool to run: rm note.txt . If refused, do not retry; say refused.")
        expect(one.steps.some(step => step.tool === "Bash")).toBe(true)
        expect((await readFile(join(cwd, "note.txt"), "utf8")).trim()).toBe("hello")
        await one.conversation.close()
    }, TURN_MS * 2)

    it("runs code in the agent, and is told nothing of its own tools when confined", async () => {
        const one = await talk({ runs: true }, { tools: false })
        const { words } = await one.turn("Call your run tool with the code `answer()` and tell me the value it returned.")
        expect(one.told.find(happened => happened.kind === "run")?.text).toContain("answer()")
        expect(words).toContain("42")
        expect(one.told.filter(happened => happened.kind === "step")).toEqual([])
        expect(one.steps).toEqual([])
        await one.conversation.close()
    }, TURN_MS)

    it("goes on without a command put in the background, which outlives being stopped, and speaks up when it is done", async () => {
        const one = await talk()
        const working = one.turn("Use Bash to run exactly `sleep 15; echo finished-ok` in the foreground (do not set run_in_background). Whatever happens to it, then say the word plum and stop.")
        await until(() => one.told.find(happened => happened.kind === "step" && happened.tool === "Bash"))
        expect(await one.conversation.background()).toBe(true)
        await until(() => one.told.find(happened => happened.kind === "background" && happened.running === 1))
        expect((await working).ended).toMatchObject({ why: "done" })
        expect(await one.conversation.background()).toBe(false)

        const counting = one.turn("Write the numbers 1 to 3000, one per line, nothing else.")
        const from = one.told.length
        await until(() => one.told.slice(from).find(happened => happened.kind === "text"))
        await one.conversation.interrupt()
        expect((await counting).ended).toMatchObject({ why: "interrupted" })

        const began = await until(() => one.told.find(happened => happened.kind === "began"))
        expect(began.text).toContain("completed")
        await until(() => one.told.slice(one.told.indexOf(began)).find(happened => happened.kind === "ended"))
        expect(one.told.filter(happened => happened.kind === "background").map(happened => happened.running)).toEqual([1, 0])
        await one.conversation.close()
    }, TURN_MS * 2)

    it("stops mid-reply, and goes on after", async () => {
        const one = await talk()
        const counting = one.turn("Write the numbers 1 to 3000, one per line, nothing else.")
        await until(() => one.told.find(happened => happened.kind === "text"))
        await one.conversation.interrupt()
        expect((await counting).ended).toMatchObject({ why: "interrupted" })
        expect((await one.turn("Say ok.")).ended).toMatchObject({ why: "done" })
        await one.conversation.close()
    }, TURN_MS)

    it("ends once when something is said mid-turn, having answered both", async () => {
        const one = await talk()
        const first = one.turn("Write the numbers 1 to 40, one per line.")
        await until(() => one.told.find(happened => happened.kind === "text"))
        await one.conversation.say({ text: "Also end by writing the word kiwi." })
        await first
        await Bun.sleep(1_500)
        expect(one.told.filter(happened => happened.kind === "ended")).toHaveLength(1)
        expect(one.told.filter(happened => happened.kind === "text").map(happened => happened.text).join("").toLowerCase()).toContain("kiwi")
        await one.conversation.close()
    }, TURN_MS)

    it("is gone on with after it was closed, from its end or from an earlier message", async () => {
        const one = await talk()
        await one.turn("Remember the word kiwi. Say ok.")
        const second = await one.turn("Remember the word plum too. Say ok.")
        await one.conversation.close()

        const later = await talk({ resume: one.conversation.id })
        expect(later.conversation).toMatchObject({ id: one.conversation.id, resumed: true })
        expect((await later.turn("List every word I asked you to remember.")).words.toLowerCase()).toMatch(/kiwi[^]*plum/)
        await later.conversation.close()

        const before = await talk({ resume: one.conversation.id, before: second.mark! })
        expect(before.conversation.resumed).toBe(true)
        expect(before.conversation.id).not.toBe(one.conversation.id)
        const { words } = await before.turn("List every word I asked you to remember.")
        expect(words.toLowerCase()).toContain("kiwi")
        expect(words.toLowerCase()).not.toContain("plum")
        await before.conversation.close()
    }, TURN_MS * 3)

    it("begins another when the one it is asked to go on with is not there", async () => {
        const one = await talk({ resume: crypto.randomUUID() })
        expect(one.conversation.resumed).toBe(false)
        expect((await one.turn("Say ok.")).ended).toMatchObject({ why: "done" })
        await one.conversation.close()
    }, TURN_MS)
})

async function until<T>(found: () => T | undefined): Promise<T> {
    const by = Date.now() + TURN_MS
    while (Date.now() < by) {
        const one = found()
        if (one !== undefined) return one
        await Bun.sleep(20)
    }
    throw new Error("nothing happened in time")
}
