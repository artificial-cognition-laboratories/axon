import { describe, expect, test } from "bun:test"
import type { AxonEngineDriver, EngineCapability, EngineRequirements } from "@arcforge/types"
import { Engines, fromModalities, fromOllamaCapabilities, fromPipelineTag, gather } from "../../src/catalogue"
import type { AxonProvider } from "../../src/catalogue"

const driver: AxonEngineDriver = {
    async *stream() {},
}

function capability(overrides: Partial<EngineCapability> & Pick<EngineCapability, "id" | "provider">): EngineCapability {
    return {
        name: overrides.id,
        type: "generate",
        in: ["text"],
        out: ["text"],
        context: 128_000,
        structured: true,
        ...overrides,
    }
}

function provider(name: string, capabilities: EngineCapability[], fail?: string): AxonProvider {
    return {
        name,
        async catalogue() {
            if (fail) throw new Error(fail)
            return capabilities
        },
        async resolve() {
            return null
        },
        create() {
            return driver
        },
    }
}

describe("modality classification", () => {
    test("a mapped pipeline tag yields a shape", () => {
        expect(fromPipelineTag("automatic-speech-recognition")).toEqual({
            type: "transform",
            in: ["audio"],
            out: ["text"],
        })
    })

    test("voice activity detection is a stateful stream", () => {
        expect(fromPipelineTag("voice-activity-detection")?.type).toBe("stream")
    })

    test("an unmapped tag is refused rather than guessed", () => {
        expect(fromPipelineTag("tabular-regression")).toBeNull()
        expect(fromPipelineTag(undefined)).toBeNull()
    })

    test("ollama vision widens the input modalities", () => {
        expect(fromOllamaCapabilities(["chat"]).in).toEqual(["text"])
        expect(fromOllamaCapabilities(["chat", "vision"]).in).toEqual(["text", "image"])
    })

    test("published modality arrays pass through", () => {
        expect(fromModalities(["text", "image"], ["text"])).toEqual({
            type: "generate",
            in: ["text", "image"],
            out: ["text"],
        })
    })

    test("an unknown upstream modality narrows rather than removes the model", () => {
        expect(fromModalities(["text", "hologram"], undefined).in).toEqual(["text"])
    })
})

describe("a model that is not to be had", () => {
    const requirements: EngineRequirements = { main: { type: "generate", in: "text", out: "text", primary: true } }
    const have = capability({ id: "small", provider: "ours" })
    const pool = () => Engines({ requirements: requirements, capabilities: [have], providers: new Map([["ours", provider("ours", [have])]]), model: "theirs:big" })
    const call = async (engines: ReturnType<typeof pool>) => { for await (const _ of (engines.get("main").driver as AxonEngineDriver).stream({ messages: [] })) { /* nothing is said */ } }

    test("is refused by name when it is called, and another answers only once it is chosen", async () => {
        const engines = pool()
        await expect(call(engines)).rejects.toMatchObject({ fault: { code: "MODEL_UNAVAILABLE", provider: "theirs", model: "big", retryable: false } })
        expect((await engines.choices()).map(one => one.id)).toEqual(["small"])
        await engines.select("ours:small")
        expect(engines.get("main").binding.absent).toBeUndefined()
        await call(engines)
    })

    test("holds a role that had another, for a session that was on it", async () => {
        const engines = pool()
        await engines.select("ours:small")
        engines.withhold("theirs:big")
        expect(engines.get("main").binding.capability).toMatchObject({ provider: "theirs", id: "big" })
        await expect(call(engines)).rejects.toThrow("big is not available")
    })
})

describe("gather", () => {
    test("merges every provider's capabilities", async () => {
        const result = await gather([
            provider("axon", [capability({ id: "a", provider: "axon" })]),
            provider("ollama", [capability({ id: "b", provider: "ollama", local: true })]),
        ])

        expect(result.capabilities).toHaveLength(2)
        expect(result.failures).toHaveLength(0)
    })

    test("an unreachable provider is a visible failure, never a shorter list", async () => {
        const result = await gather([
            provider("axon", [capability({ id: "a", provider: "axon" })]),
            provider("ollama", [], "daemon not running"),
        ])

        expect(result.capabilities).toHaveLength(1)
        expect(result.failures).toEqual([{ provider: "ollama", message: "daemon not running" }])
    })

    test("one failure does not prevent the others answering", async () => {
        const result = await gather([
            provider("a", [], "down"),
            provider("b", [capability({ id: "b", provider: "b" })]),
        ])

        expect(result.capabilities).toHaveLength(1)
        expect(result.failures).toHaveLength(1)
    })
})

describe("Engines", () => {
    test("reports live driver effort and clears it when switching to a model without it", async () => {
        const first = capability({ id: "thinking", provider: "test" })
        const second = capability({ id: "plain", provider: "test" })
        const supplied: AxonProvider = {
            ...provider("test", [first, second]),
            create: capability => capability.id === first.id ? { ...driver, effort: "low" } : driver,
        }
        const engines = Engines({
            requirements: { main: { type: "generate", in: "text", out: "text" } },
            capabilities: [first, second],
            providers: new Map([["test", supplied]]),
            model: "test:thinking",
        })
        expect(engines.get("main").binding.effort).toBe("low")
        await engines.select("test:plain")
        expect(engines.get("main").binding.effort).toBeUndefined()
    })

    const cloud = capability({ id: "cloud/big", provider: "axon", context: 200_000 })
    const local = capability({ id: "local/small", provider: "ollama", context: 32_000, local: true })

    const providers = new Map<string, AxonProvider>([
        ["axon", provider("axon", [cloud])],
        ["ollama", provider("ollama", [local])],
    ])

    test("binds declared roles at construction", () => {
        const requirements: EngineRequirements = {
            main: { type: "generate", in: "text", out: "text", context: 100_000 },
        }

        const engines = Engines({ requirements, capabilities: [cloud, local], providers })

        expect(engines.has("main")).toBe(true)
        expect(engines.get("main").binding.capability.id).toBe("cloud/big")
    })

    test("an unfilled optional role answers has() with false", () => {
        const requirements: EngineRequirements = {
            percept: { type: "generate", in: "text", out: "text", context: 999_999, optional: true },
        }

        const engines = Engines({ requirements, capabilities: [cloud], providers })

        expect(engines.has("percept")).toBe(false)
        expect(engines.resolution.missing).toHaveLength(0)
    })

    test("calling an unbound role throws rather than returning a null driver", () => {
        const engines = Engines({ requirements: {}, capabilities: [], providers })

        expect(() => engines.get("main")).toThrow(/ENGINE_ROLE_UNBOUND/)
    })

    test("asking about a role that was never declared is a question, not an error", () => {
        const engines = Engines({ requirements: {}, capabilities: [], providers })

        expect(engines.has("anything")).toBe(false)
    })

    test("rebind points a role at a different model", () => {
        const requirements: EngineRequirements = {
            main: { type: "generate", in: "text", out: "text", context: 32_000 },
        }

        const engines = Engines({ requirements, capabilities: [cloud, local], providers })
        const before = engines.get("main").binding.capability.id

        engines.rebind("main", cloud)

        expect(engines.get("main").binding.capability.id).toBe("cloud/big")
        expect(before).toBe("local/small")
    })

    /**
     * `select()` — the model picker's one entry point.
     *
     * ── What these defend ───────────────────────────────────────────────────
     *
     * `rebind()` takes a capability; a picker has a STRING. Nothing bridged the
     * two, so the TUI's model picker could not reach `rebind()` at all: it
     * wrote the choice to the agent's config and waited for a hot reload to
     * apply it. A reload deliberately does not re-resolve inference, so the
     * live binding never moved and the pick only took effect after a full
     * reboot — the user picked a model, the picker showed it as current, and
     * replies kept coming from the previous one.
     */
    describe("select — a picked model string, applied to the live binding", () => {
        const requirements: EngineRequirements = {
            main: { type: "generate", in: "text", out: "text", context: 32_000, primary: true },
        }

        test("repoints the primary role at the picked model", async () => {
            const engines = Engines({ requirements, capabilities: [cloud, local], providers })

            const bound = await engines.select("cloud/big")

            expect(bound?.id).toBe("cloud/big")
            expect(engines.get("main").binding.capability.id).toBe("cloud/big")
        })

        test("offers exactly what it would accept", async () => {
            const small = capability({ id: "cloud/blind", provider: "axon", context: 200_000 })
            const seeing: EngineRequirements = { main: { type: "generate", in: ["text", "image"], out: "text", primary: true } }
            const sighted = { ...cloud, in: ["text", "image"] as typeof cloud.in }
            const engines = Engines({ requirements: seeing, capabilities: [sighted, small], providers })
            const offered = await engines.choices()
            expect(offered.map(choice => choice.id)).toEqual(["cloud/big"])
            expect(await engines.select("cloud/blind")).toBeNull()
        })

        test("honours a provider-qualified pin", async () => {
            // `"provider:model"` is how the picker names a route explicitly,
            // and how a model reachable through two providers is disambiguated.
            const engines = Engines({ requirements, capabilities: [cloud, local], providers })

            expect((await engines.select("axon:cloud/big"))?.id).toBe("cloud/big")
            expect(engines.get("main").binding.capability.id).toBe("cloud/big")
        })

        test("a pin naming the wrong route for a real model is not honoured", async () => {
            // `cloud/big` exists, but on `axon` — not on `ollama`. Matching the
            // model alone would silently run it through a route the user did
            // not ask for, which is the failure a qualified pin exists to
            // prevent.
            const engines = Engines({ requirements, capabilities: [cloud, local], providers })
            const before = engines.get("main").binding.capability.id

            expect(await engines.select("ollama:cloud/big")).toBeNull()
            expect(engines.get("main").binding.capability.id).toBe(before)
        })

        test("returns null for a model no declared provider supplies", async () => {
            // A pin PREFERS and never requires, so a model the pool cannot
            // supply is a choice that could not be honoured — not an error.
            // The binding must be left exactly as it was.
            const engines = Engines({ requirements, capabilities: [cloud, local], providers })
            const before = engines.get("main").binding.capability.id

            expect(await engines.select("nothing/here")).toBeNull()
            expect(engines.get("main").binding.capability.id).toBe(before)
        })

        test("picking the model already bound is a no-op that still reports it", async () => {
            // Rebuilding the driver would drop a warm connection for no change,
            // but the caller still needs to know the pick was honoured.
            const engines = Engines({ requirements, capabilities: [cloud, local], providers })
            const current = engines.get("main")

            const bound = await engines.select(current.binding.capability.id)

            expect(bound?.id).toBe(current.binding.capability.id)
            expect(engines.get("main").driver).toBe(current.driver)
        })

        test("names the role a picker edits", () => {
            const engines = Engines({ requirements, capabilities: [cloud, local], providers })
            expect(engines.primary).toBe("main")
        })

        test("a cognet with no primary role has nothing to pick", async () => {
            // A pure control loop declares no generate role. Inventing one
            // would put a dead entry in the picker.
            const engines = Engines({ requirements: {}, capabilities: [], providers })

            expect(engines.primary).toBeNull()
            expect(await engines.select("cloud/big")).toBeNull()
        })
    })

    test("alternates offer the other candidates for a role", () => {
        const requirements: EngineRequirements = {
            main: { type: "generate", in: "text", out: "text", context: 32_000 },
        }

        const engines = Engines({ requirements, capabilities: [cloud, local], providers })

        expect(engines.alternates("main").map(c => c.id)).toContain("cloud/big")
    })

    test("a capability from a provider outside the pool fails loudly", () => {
        const orphan = capability({ id: "ghost", provider: "nowhere" })
        const requirements: EngineRequirements = {
            main: { type: "generate", in: "text", out: "text" },
        }

        expect(() => Engines({ requirements, capabilities: [orphan], providers })).toThrow(/ENGINE_PROVIDER_MISSING/)
    })
})

test("refreshing local inventory makes a downloaded model selectable without rebinding other providers", async () => {
    const hosted = capability({ id: "hosted", provider: "cloud" })
    const installed: EngineCapability[] = []
    const providers = new Map([
        ["cloud", provider("cloud", [hosted])],
        ["local", provider("local", installed)],
    ])
    const engines = Engines({ requirements: { main: { type: "generate", in: "text", out: "text" } }, capabilities: [hosted], providers: providers })
    const before = engines.get("main").driver
    const local = capability({ id: "hf:test/chat@main/chat-Q4.gguf", provider: "local", local: true })
    installed.push(local)
    expect(await engines.select(`local:${local.id}`)).toBeNull()
    await engines.refresh("local")
    expect(engines.get("main").driver).toBe(before)
    expect((await engines.select(`local:${local.id}`))?.id).toBe(local.id)
    expect(engines.get("main").binding.capability.provider).toBe("local")
    installed.splice(0)
    await engines.refresh("local")
    expect(await engines.select(`local:${local.id}`)).toBeNull()
})
