import type { AxonProvider } from "@arcforge/engines/catalogue"
import type { EngineCapability } from "@arcforge/types"
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk"
import { ClaudeDriver } from "./driver"
import { Installed } from "./installed"
import { ClaudeRaw } from "./raw"

/** Aliases the program lists beside the models they stand for. A pin names a model, never whatever an alias means this month. */
const ALIASES: ReadonlySet<string> = new Set(["default"])

/**
 * Claude as a source of inference, two ways: holding its own conversations,
 * for `converse@1`, and raw, for a mind that keeps its own. Asked for its models on a machine without
 * `claude`, it says so: a mind that needed them is then refused with the reason.
 */
export function ClaudeProvider(opts: { env?: Readonly<Record<string, string | undefined>> } = {}): AxonProvider {
    const installed = Installed(opts)

    async function catalogue(): Promise<EngineCapability[]> {
        const found = new Map<string, EngineCapability>()
        for (const model of await installed.models()) {
            if (ALIASES.has(model.value)) continue
            const one = capability(model)
            if (!found.has(one.id)) found.set(one.id, one)
        }
        return [...found.values()].flatMap(one => [one, raw(one)])
    }

    return {
        name: "claude",
        catalogue: catalogue,
        async resolve(ref) {
            return (await catalogue()).find(one => one.id === ref) ?? null
        },
        create(chosen) {
            const made = { model: chosen.id, installed: installed }
            return chosen.type === "converse" ? ClaudeDriver(made) : ClaudeRaw(made)
        },
    }
}

/** How many calls it is asked at once: each is a program of its own. */
const AT_ONCE = 4

/** The same model, with nothing around it. */
function raw({ steers: _, ...one }: EngineCapability): EngineCapability {
    return { ...one, type: "generate", structured: true, slots: AT_ONCE }
}

function capability(model: ModelInfo): EngineCapability {
    return {
        id: model.resolvedModel ?? model.value,
        provider: "claude",
        name: `Claude ${model.displayName}`,
        type: "converse",
        in: ["text", "image"],
        out: ["text"],
        steers: true,
        ...(model.supportedEffortLevels?.length ? { efforts: model.supportedEffortLevels } : {}),
    }
}
