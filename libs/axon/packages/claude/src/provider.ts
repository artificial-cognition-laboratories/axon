import type { AxonProvider } from "@arcforge/engines/catalogue"
import type { EngineCapability } from "@arcforge/types"
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk"
import { ClaudeDriver } from "./driver"
import { Installed } from "./installed"

/** Aliases the program lists beside the models they stand for. A pin names a model, never whatever an alias means this month. */
const ALIASES: ReadonlySet<string> = new Set(["default"])

/**
 * Claude as a source of inference: one that holds its own conversations, so it
 * fills `converse@1` and nothing else. Asked for its models on a machine without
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
        return [...found.values()]
    }

    return {
        name: "claude",
        catalogue: catalogue,
        async resolve(ref) {
            return (await catalogue()).find(one => one.id === ref) ?? null
        },
        create(chosen) {
            return ClaudeDriver({ model: chosen.id, installed: installed })
        },
    }
}

function capability(model: ModelInfo): EngineCapability {
    return {
        id: model.resolvedModel ?? model.value,
        provider: "claude",
        name: `Claude ${model.displayName}`,
        type: "converse",
        in: ["text"],
        out: ["text"],
        steers: true,
        ...(model.supportedEffortLevels?.length ? { efforts: model.supportedEffortLevels } : {}),
    }
}
