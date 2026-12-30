import type { AxonProvider } from "@arcforge/engines/catalogue"
import type { EngineCapability } from "@arcforge/types"
import { ClaudeProvider } from "@arcforge/claude"
import { CodexProvider } from "@arcforge/codex"
import { distribution } from "../control/paths"

/** A program the person installed and signed in to, and what it offers. `why` is what it said when it offers nothing. */
export type Program = { provider: string; models: EngineCapability[]; why: string | null }

/**
 * Programs — the programs on this machine that bring their own models:
 * `claude` and `codex`, as the person is signed in to them. Every agent is
 * given them, and a surface choosing a model lists them from here.
 *
 * Claude only in a build from source. Anthropic does not let a product offer
 * its users their own Claude sign-in without its approval, and there is none:
 * the published build reaches Claude by API key or by OpenRouter instead.
 */
export function Programs(opts: { providers?: readonly AxonProvider[]; build?: "production" | "development" } = {}) {
    const build = opts.build ?? distribution()
    const providers = opts.providers ?? [...(build === "development" ? [ClaudeProvider()] : []), CodexProvider()]

    /** Ask one what it offers. It is started to be asked; nothing is said to a model, so it costs nothing. */
    async function ask(provider: AxonProvider): Promise<Program> {
        try {
            const found = new Map<string, EngineCapability>()
            // The same model held by the program and raw is one choice: which of the two is the mind's to say.
            for (const model of await provider.catalogue()) if (!found.has(model.id)) found.set(model.id, model)
            const models = [...found.values()]
            return { provider: provider.name, models: models, why: models.length > 0 ? null : "it offers no models" }
        } catch (cause) {
            return { provider: provider.name, models: [], why: cause instanceof Error ? cause.message : String(cause) }
        }
    }

    return {
        providers: providers,
        /** Each program, asked now. One that is missing or signed out says so, and does not hide the others. */
        list: (): Promise<Program[]> => Promise.all(providers.map(ask)),
    }
}

export type ProgramsT = ReturnType<typeof Programs>
