import { expect, test } from "bun:test"
import type { AxonProvider } from "@arcforge/engines/catalogue"
import type { EngineCapability } from "@arcforge/types"
import { Programs } from "../../src/agents/index"

const model: EngineCapability = { id: "one", provider: "claude", name: "One", type: "converse", in: ["text"], out: ["text"] }
const offering = (name: string, catalogue: AxonProvider["catalogue"]): AxonProvider => ({
    name: name, catalogue: catalogue, resolve: async () => null, create: () => { throw new Error("nothing here is run") },
})

test("a model offered held and raw is one choice, and a program that is missing says so without hiding the rest", async () => {
    const programs = Programs({ providers: [
        offering("claude", async () => [model, { ...model, type: "generate" }]),
        offering("codex", async () => { throw new Error("Codex is not installed on this machine") }),
    ] })
    expect(await programs.list()).toEqual([
        { provider: "claude", models: [model], why: null },
        { provider: "codex", models: [], why: "Codex is not installed on this machine" },
    ])
})

test("only a build from source offers the person's own Claude sign-in", () => {
    const offered = (build: "production" | "development") => Programs({ build: build }).providers.map(one => one.name)
    expect(offered("development")).toEqual(["claude", "codex"])
    expect(offered("production")).toEqual(["codex"])
})
