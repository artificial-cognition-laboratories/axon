import type { EngineBinding, ResolvedEngineFacts } from "@arcforge/types"

/** What a bound role may be told of what fills it: what it can do, never which model or whose. */
export function facts({ requirement, capability, slots }: EngineBinding): ResolvedEngineFacts {
    // A conversation the runtime holds takes in what is said at its next step.
    const steers = requirement.type === "converse" && capability.type !== "converse" ? true : capability.steers
    return {
        type: requirement.type,
        ...(capability.context !== undefined ? { context: capability.context } : {}),
        modalities: { in: [...capability.in], out: [...capability.out] },
        slots: slots,
        ...(steers !== undefined ? { steers: steers } : {}),
    }
}
