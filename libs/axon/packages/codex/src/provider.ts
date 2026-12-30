import type { AxonProvider } from "@arcforge/engines/catalogue"
import { ENGINE_EFFORTS, type EngineCapability, type EngineEffort } from "@arcforge/types"
import { CodexDriver } from "./driver"
import { Installed, type CodexModel } from "./installed"

/**
 * Codex as a source of inference: the program the person installed, which holds
 * its own conversations, so it fills `converse@1`. Asked for its models on a
 * machine without it, it says so.
 */
export function CodexProvider(opts: { env?: Readonly<Record<string, string | undefined>> } = {}): AxonProvider {
    const installed = Installed(opts)

    async function catalogue(): Promise<EngineCapability[]> {
        return (await installed.models()).map(capability)
    }

    return {
        name: "codex",
        catalogue: catalogue,
        async resolve(ref) {
            return (await catalogue()).find(one => one.id === ref) ?? null
        },
        create(chosen) {
            return CodexDriver({ model: chosen.id, sees: chosen.in.includes("image"), installed: installed })
        },
    }
}

function capability(model: CodexModel): EngineCapability {
    const efforts = model.supportedReasoningEfforts.map(one => one.reasoningEffort).filter((effort): effort is EngineEffort => (ENGINE_EFFORTS as readonly string[]).includes(effort))
    return {
        id: model.model,
        provider: "codex",
        name: `Codex ${model.displayName}`,
        type: "converse",
        in: model.inputModalities.includes("image") ? ["text", "image"] : ["text"],
        out: ["text"],
        steers: true,
        ...(efforts.length > 0 ? { efforts: efforts } : {}),
    }
}
