import type { EngineEffort } from "@arcforge/types"

/** What the hosted APIs have a word for. */
export type SentEffort = Exclude<EngineEffort, "max">

export const SENT_EFFORTS: readonly SentEffort[] = ["low", "medium", "high", "xhigh"]

/** An effort as a hosted API is asked for it: the most there is, where the most it knows is less. */
export function sent(effort: EngineEffort): SentEffort {
    return effort === "max" ? "xhigh" : effort
}
