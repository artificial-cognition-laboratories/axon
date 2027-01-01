import { describe, expect, test } from "bun:test"
import type { EngineCapability } from "@arcforge/types"
import { Engines, type AxonProvider } from "../../src/catalogue"
import { resolveEngines } from "../../src/resolver"

/** Who can hold a conversation: a program made for it, or any model that writes text. */

const one = (provider: string, id: string, type: "converse" | "generate", more: Partial<EngineCapability> = {}): EngineCapability =>
    ({ id: id, provider: provider, name: id, type: type, in: ["text"], out: ["text"], ...more })

const NEEDS = { main: { type: "converse" as const, in: "text" as const, out: "text" as const, primary: true } }
const KIMI = one("openrouter", "kimi", "generate", { context: 1_000_000 })
const CLAUDE = one("claude", "opus", "converse")
const CODEX = [one("codex", "gpt", "generate", { context: 1_000_000 }), one("codex", "gpt", "converse")]
const MOCK = one("mock", "default", "generate", { context: 2_000_000, standin: true })
const bound = (catalogue: EngineCapability[], model?: string) => resolveEngines(NEEDS, catalogue, model ? { model: model } : {}).bound[0]?.capability

describe("a role that converses", () => {
    test("takes a program made for it first, and any model that writes text where there is none", () => {
        expect(bound([KIMI, CLAUDE])).toBe(CLAUDE)
        expect(bound([KIMI])).toBe(KIMI)
        expect(bound([KIMI, CLAUDE], "openrouter:kimi")).toBe(KIMI)
    })

    test("never lands on a stand-in nobody asked for", () => {
        expect(bound([MOCK])).toBeUndefined()
        expect(bound([MOCK], "mock:default")).toBe(MOCK)
    })

    test("a model offered both ways is one choice, had as its own program", async () => {
        const provider = { name: "codex", catalogue: async () => CODEX, resolve: async () => null, create: (chosen: EngineCapability) => ({ kind: chosen.type } as never) }
        const engines = Engines({ requirements: NEEDS, capabilities: CODEX, providers: new Map([["codex", provider]]), model: "codex:gpt" })
        expect(engines.get("main").binding.capability.type).toBe("converse")
        expect(await engines.choices()).toEqual([CODEX[1]!])
        expect((await engines.select("codex:gpt"))?.type).toBe("converse")
    })

    test("the other way round is refused: a program that holds its own conversation is no raw model", () => {
        expect(resolveEngines({ main: { ...NEEDS.main, type: "generate" } }, [CLAUDE]).missing).toHaveLength(1)
    })
})

describe("a source found on the machine", () => {
    test("is asked only when someone wants to choose, once, and one that cannot answer offers nothing", async () => {
        const asked: string[] = []
        const source = (name: string, answers: () => EngineCapability[]): AxonProvider => ({
            name: name,
            async catalogue() { asked.push(name); return answers() },
            resolve: async () => null,
            create: () => ({ kind: "generate", async *stream() {} }),
        })
        const here = one("here", "small", "generate")
        const engines = Engines({
            requirements: { main: { type: "generate", in: "text", out: "text", primary: true } },
            capabilities: [here],
            providers: new Map([["here", source("here", () => [here])], ["claude", source("claude", () => [one("claude", "opus", "generate")])], ["broken", source("broken", () => { throw new Error("not installed") })]]),
            unasked: ["claude", "broken"],
        })
        expect(asked).toEqual([])
        expect((await engines.choices()).map(choice => choice.id)).toEqual(["small", "opus"])
        await engines.choices()
        expect(asked).toEqual(["claude", "broken"])
        expect((await engines.select("claude:opus"))?.id).toBe("opus")
    })

    test("is asked when a model of its is picked by name, as a session taken up again picks the one it was on", async () => {
        const asked: string[] = []
        const here = one("here", "small", "generate")
        const engines = Engines({
            requirements: { main: { type: "generate", in: "text", out: "text", primary: true } },
            capabilities: [here],
            providers: new Map([["here", { name: "here", catalogue: async () => [here], resolve: async () => null, create: () => ({ kind: "generate", async *stream() {} }) }], ["claude", { name: "claude", async catalogue() { asked.push("claude"); return [one("claude", "opus", "generate")] }, resolve: async () => null, create: () => ({ kind: "generate", async *stream() {} }) }]]),
            unasked: ["claude"],
        })
        expect((await engines.select("claude:opus"))?.id).toBe("opus")
        expect(engines.get("main").binding.capability.provider).toBe("claude")
        await engines.select("claude:opus")
        expect(asked).toEqual(["claude"])
    })
})
