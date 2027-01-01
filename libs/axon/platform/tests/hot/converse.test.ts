import { afterEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AxonCloud } from "@arcforge/cloud"
import { KERNEL_ABI_VERSION, type ConverseHappened, type EscalationCall } from "@arcforge/types"
import { AxonBlueprint } from "../../../core/src/platform"
import { SupervisorSideServices } from "../../src/link"

/** Everything between a mind and a model that holds its own conversation, with a scripted model at the end of it. */

const open: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of open.splice(0)) await close() })

async function supervisor(given: { policy?: Record<string, unknown>; decide?: (call: EscalationCall) => Promise<boolean> } = {}) {
    const root = await mkdtemp(join(tmpdir(), "axon-converse-"))
    const blueprint = AxonBlueprint({
        paths: { root: root, data: ".agent/data", workspace: root },
        profileProviders: [{ provider: "mock-converse" }],
        config: { ...(given.policy ? { policy: given.policy } : {}) } as never,
        cognet: { name: "fixture", version: "1.0.0", abi: KERNEL_ABI_VERSION, path: "/unused", hash: "fixture", mode: { kind: "invocation" }, uses: { main: { interface: "converse@1", named: "converse@1", methods: {}, primary: true } } } as never,
    })
    const services = await SupervisorSideServices({
        blueprint: blueprint,
        cloud: AxonCloud({ reporting: false, environmentCredentials: false }),
        sessionId: crypto.randomUUID(),
        ...(given.decide ? { escalate: given.decide } : {}),
    })
    open.push(async () => { await services.close(); await rm(root, { recursive: true, force: true }) })
    const never = new AbortController().signal
    const call = (method: string, args: Record<string, unknown> = {}, signal = never) => services.converse({ role: "main", method: method, args: args }, signal)
    return { services: services, call: call }
}

type Called = Awaited<ReturnType<typeof supervisor>>["call"]

async function opened(call: Called, brief: Record<string, unknown> = {}): Promise<{ id: string; resumed: boolean }> {
    return await call("open", { brief: { instructions: "be brief", runs: true, ...brief } }) as { id: string; resumed: boolean }
}

/** Listen until the turn is over, answering what is asked with `ran`. */
async function turn(call: Called, id: string, from = 0, ran: (code: string) => string = code => code): Promise<{ happened: ConverseHappened[]; heard: number; batches: number }> {
    const happened: ConverseHappened[] = []
    let heard = from
    let batches = 0
    while (happened.at(-1)?.kind !== "ended") {
        const got = await call("next", { id: id, heard: heard }) as { heard: number; happened: ConverseHappened[] }
        batches++
        heard = got.heard
        happened.push(...got.happened)
        for (const one of got.happened) if (one.kind === "run") await call("answer", { id: id, answer: { step: one.step, ok: true, text: ran(one.text!) } })
    }
    return { happened: happened, heard: heard, batches: batches }
}

const words = (happened: ConverseHappened[]) => happened.filter(one => one.kind === "text").map(one => one.text).join("").trim()

describe("a conversation the model holds", () => {
    it("says a reply in a few batches, however many pieces it was written in", async () => {
        const { call } = await supervisor()
        const { id, resumed } = await opened(call)
        expect(resumed).toBe(false)
        await call("say", { id: id, said: { text: Array.from({ length: 60 }, (_, at) => `w${at}`).join(" ") } })
        const { happened, batches } = await turn(call, id)
        expect(words(happened)).toStartWith("you said w0 w1")
        expect(words(happened)).toEndWith("w59")
        expect(batches).toBeLessThan(15)
        expect(happened.at(-1)).toMatchObject({ kind: "ended", why: "done" })
    })

    it("tells again what was sent and never heard", async () => {
        const { call } = await supervisor()
        const { id } = await opened(call)
        await call("say", { id: id, said: { text: "hello" } })
        const lost = await call("next", { id: id, heard: 0 }) as { happened: ConverseHappened[] }
        const { happened } = await turn(call, id, 0)
        expect(happened.slice(0, lost.happened.length)).toEqual(lost.happened)
        expect(words(happened)).toBe("you said hello")
    })

    it("loses nothing to a listener that is cancelled", async () => {
        const { call } = await supervisor()
        const { id } = await opened(call)
        const gone = new AbortController()
        const listening = call("next", { id: id, heard: 0 }, gone.signal)
        listening.catch(() => {})
        gone.abort()
        await expect(listening).rejects.toThrow()
        await call("say", { id: id, said: { text: "hello" } })
        expect(words((await turn(call, id)).happened)).toBe("you said hello")
    })

    it("has its code run by the mind, and goes on with the answer", async () => {
        const { call } = await supervisor()
        const { id } = await opened(call)
        await call("say", { id: id, said: { text: "run 1 + 1" } })
        const { happened } = await turn(call, id, 0, code => `${code} is 2`)
        expect(words(happened)).toBe("ok: 1 + 1 is 2")
    })

    it("is shown pictures, whole, with words or without", async () => {
        const { call } = await supervisor()
        const { id } = await opened(call)
        const picture = { mime: "image/png", data: "AQID" }
        await call("say", { id: id, said: { text: "look", pictures: [picture] } })
        const first = await turn(call, id)
        expect(words(first.happened)).toBe("you said saw image/png of 3\nyou said look")
        await call("say", { id: id, said: { text: "", pictures: [picture] } })
        expect(words((await turn(call, id, first.heard)).happened)).toBe("you said saw image/png of 3")
        await expect(call("say", { id: id, said: { text: "" } })).rejects.toThrow()
    })

    it("folds what is said mid-turn into the turn", async () => {
        const { call } = await supervisor()
        const { id } = await opened(call)
        await call("say", { id: id, said: { text: "wait 60" } })
        await call("say", { id: id, said: { text: "this too" } })
        const { happened } = await turn(call, id)
        expect(words(happened)).toContain("and this too")
        expect(happened.filter(one => one.kind === "ended")).toHaveLength(1)
    })

    it("stops when it is told to, and can be spoken to after", async () => {
        const { call } = await supervisor()
        const { id } = await opened(call)
        await call("say", { id: id, said: { text: "wait 60000" } })
        await call("interrupt:all")
        const { happened, heard } = await turn(call, id)
        expect(happened.at(-1)).toMatchObject({ kind: "ended", why: "interrupted" })
        await call("say", { id: id, said: { text: "still there" } })
        expect(words((await turn(call, id, heard)).happened)).toBe("you said still there")
    })

    it("goes on without a command put in the background, and speaks up by itself when that is done", async () => {
        const { services, call } = await supervisor()
        const { id } = await opened(call)
        expect(await services.background()).toBe(false)
        await call("say", { id: id, said: { text: "sleep 120" } })
        await Bun.sleep(20)
        expect(await services.background()).toBe(true)
        const first = await turn(call, id)
        expect(words(first.happened)).toBe("it goes on")
        expect(first.happened.some(one => one.kind === "background" && one.running === 1)).toBe(true)

        const own = await turn(call, id, first.heard)
        expect(own.happened.map(one => one.kind).filter(kind => kind !== "text" && kind !== "usage")).toEqual(["background", "began", "ended"])
        expect(words(own.happened)).toBe("you said the command finished")
        // Both turns are on the record, and how many it had going.
        expect(services.session.kernelLog.filter(event => event.type === "kernel:engine:complete")).toHaveLength(2)
        expect(services.session.log.flatMap(event => event.type === "axon:background" ? [event.data.running] : [])).toEqual([1, 0])
    })

    it("goes on with a conversation it is reopened with, or from an earlier point in it", async () => {
        const { call } = await supervisor()
        const { id } = await opened(call)
        let heard = 0
        const marks: string[] = []
        for (const text of ["one", "two"]) {
            await call("say", { id: id, said: { text: text } })
            const said = await turn(call, id, heard)
            heard = said.heard
            marks.push(said.happened.find(one => one.kind === "said")!.mark!)
        }
        expect(await opened(call, { resume: id })).toEqual({ id: id, resumed: true })
        const earlier = await opened(call, { resume: id, before: marks[1] })
        expect(earlier.resumed).toBe(true)
        expect(earlier.id).not.toBe(id)
        await call("say", { id: earlier.id, said: { text: "history" } })
        expect(words((await turn(call, earlier.id)).happened)).toBe("one")
    })

    it("says so when a conversation is not there", async () => {
        const { call } = await supervisor()
        expect((await opened(call, { resume: "nothing-like-it" })).resumed).toBe(false)
        await expect(call("say", { id: "nothing-like-it", said: { text: "hi" } })).rejects.toThrow(/no conversation nothing-like-it/)
    })
})

describe("what a model may do on the machine", () => {
    it("takes the steps the policy allows, and each is recorded", async () => {
        const { services, call } = await supervisor({ policy: { shell: { allow: ["echo"] } } })
        const { id } = await opened(call)
        await call("say", { id: id, said: { text: "bash echo hi" } })
        expect(words((await turn(call, id)).happened)).toBe("Bash done")
        const spans = services.session.kernelLog.filter(event => event.type.startsWith("process:fn:"))
        expect(spans.map(event => event.type)).toEqual(["process:fn:start", "process:fn:complete"])
        expect(spans[0]!.data).toMatchObject({ module: "model", fn: "Bash" })
    })

    it("asks about a command no policy speaks of, as an agent's own shell does", async () => {
        const asked: EscalationCall[] = []
        const { call } = await supervisor({ decide: async one => { asked.push(one); return true } })
        const { id } = await opened(call)
        await call("say", { id: id, said: { text: "bash echo hi" } })
        expect(words((await turn(call, id)).happened)).toBe("Bash done")
        expect(asked).toMatchObject([{ fn: "shell.run:echo" }])
    })

    it("asks a person what the policy leaves to them, and holds to the answer", async () => {
        const asked: EscalationCall[] = []
        const { call } = await supervisor({ policy: { tools: { fs: { write: "escalate" }, "*": true } }, decide: async one => { asked.push(one); return asked.length > 1 } })
        const { id } = await opened(call)
        await call("say", { id: id, said: { text: "edit /tmp/a" } })
        const first = await turn(call, id)
        expect(words(first.happened)).toStartWith("refused:")
        await call("say", { id: id, said: { text: "edit /tmp/a" } })
        expect(words((await turn(call, id, first.heard)).happened)).toBe("Edit done")
        expect(asked).toHaveLength(2)
    })

    it("refuses when there is nobody to ask", async () => {
        const { call } = await supervisor({ policy: { tools: { fs: { write: "escalate" }, "*": true } } })
        const { id } = await opened(call)
        await call("say", { id: id, said: { text: "edit /tmp/a" } })
        expect(words((await turn(call, id)).happened)).toStartWith("refused:")
    })

    it("has no tools of its own when the agent is confined", async () => {
        const { call } = await supervisor({ policy: { isolation: "auto" } })
        const { id } = await opened(call)
        await call("say", { id: id, said: { text: "bash echo hi" } })
        expect(words((await turn(call, id)).happened)).toStartWith("refused:")
    })
})
