import type { EngineCapability, EngineEffort, EngineSelection } from "@arcforge/types"
import { err } from "@arcforge/err"
import type { Engines } from "./frames"

/** Something asked of what an agent thinks with, by someone who has it open. */
export type EngineAsk =
    | { do: "choices" }
    | { do: "refresh"; provider: string }
    | { do: "select"; model: string }
    | { do: "withhold"; model: string }
    | { do: "think"; effort: EngineEffort | null }

/** What came of that, and what it thinks with since. */
export type EngineAnswer = { answer: EngineCapability | readonly EngineCapability[] | null; engines: Engines | null }

/** What an agent thinks with, as values that cross to whoever has it open. */
export const engines = {
    /** The roles it has, each with what fills it now. */
    standing(selection: EngineSelection | null, roles: readonly string[]): Engines | null {
        if (!selection) return null
        const named = selection.primary !== null ? [selection.primary, ...roles] : roles
        const filled = [...new Set(named)].filter(role => selection.has(role))
        return { primary: selection.primary, effort: selection.effort, bindings: Object.fromEntries(filled.map(role => [role, selection.get(role).binding])) }
    },

    async ask(selection: EngineSelection | null, asked: EngineAsk): Promise<EngineCapability | readonly EngineCapability[] | null> {
        if (!selection) throw err("MODEL_UNAVAILABLE", { detail: "this agent has no model to choose" })
        switch (asked.do) {
            case "choices": return await selection.choices()
            case "refresh": await selection.refresh(asked.provider); return null
            case "select": return await selection.select(asked.model)
            case "withhold": await selection.withhold(asked.model); return null
            case "think": selection.think(asked.effort); return null
        }
    },
}
