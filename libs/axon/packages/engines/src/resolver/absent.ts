import type { EngineBinding, EngineCapability, EngineRequirement } from "@arcforge/types"
import type { ModelPin } from "./pin"

/** What a route is called when the pin named none. */
const ANY = "any"

/**
 * The binding of a role to a model that was asked for by name and is not to be
 * had. It stands as itself, so whoever looks sees what was chosen, and nothing
 * else answers in its place: another model may be another provider, and then
 * somebody else is paid and somebody else reads the conversation.
 */
export function absent(role: string, requirement: EngineRequirement, pin: ModelPin, catalogue: readonly EngineCapability[]): EngineBinding {
    return {
        role: role,
        requirement: requirement,
        // Said to take pictures, so that one sent to it is refused for what is really wrong.
        capability: { id: pin.model, provider: pin.provider ?? ANY, name: pin.model, type: "generate", in: ["text", "image"], out: ["text"] },
        slots: 1,
        absent: why(pin, catalogue),
    }
}

/** Why nothing answers to a pin. "Wrong provider" and "wrong model" are put right differently. */
function why(pin: ModelPin, catalogue: readonly EngineCapability[]): string {
    if (pin.provider === undefined) return `no declared provider supplies "${pin.model}"`
    if (catalogue.some(candidate => candidate.provider === pin.provider)) return `"${pin.provider}" has no model of that name that can do this`
    const elsewhere = catalogue.some(candidate => candidate.id === pin.model)
    return `no "${pin.provider}" provider is declared${elsewhere ? " — the model exists on another route" : `, and no candidate matches "${pin.model}"`}`
}
