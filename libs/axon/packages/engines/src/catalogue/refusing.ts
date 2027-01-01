import type { AxonEngineDriver, EngineBinding } from "@arcforge/types"
import { failure } from "../shared"

/** Refusing — stands in for a model that is not to be had: every call fails, saying which was asked for and why there is none. */
export function Refusing({ capability, absent }: EngineBinding & { absent: string }): AxonEngineDriver {
    return {
        async *stream() {
            throw failure({
                code: "MODEL_UNAVAILABLE",
                message: `${capability.name} is not available: ${absent}. Choose another model to go on.`,
                retryable: false,
                provider: capability.provider,
                model: capability.id,
            })
        },
    }
}
