import type { SDKAssistantMessage, SDKAssistantMessageError, SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk"
import type { AxonEngineFault, AxonEngineFaultCode } from "@arcforge/types"

type Named = {
    code: AxonEngineFaultCode
    /** The same thing asked again may be answered. */
    retryable: boolean
    /** For whoever has only our screen, where Claude's own words assume its own. */
    plainly?: string
}

/** What Claude calls each thing that goes wrong, as what every provider's failures are called. */
const NAMED: Readonly<Record<SDKAssistantMessageError, Named>> = {
    authentication_failed: { code: "AUTH", retryable: false, plainly: "Claude is not signed in on this machine. Run `claude` in a terminal and sign in, then try again." },
    oauth_org_not_allowed: { code: "AUTH", retryable: false, plainly: "The organisation Claude is signed in to does not allow this. Run `claude` in a terminal to sign in to another." },
    account_on_hold: { code: "AUTH", retryable: false },
    verification_required: { code: "AUTH", retryable: false },
    cloud_credential_error: { code: "AUTH", retryable: false },
    billing_error: { code: "QUOTA", retryable: false },
    rate_limit: { code: "RATE_LIMIT", retryable: true },
    overloaded: { code: "TRANSPORT", retryable: true },
    server_error: { code: "TRANSPORT", retryable: true },
    invalid_request: { code: "INVALID_REQUEST", retryable: false },
    model_not_found: { code: "INVALID_REQUEST", retryable: false },
    max_output_tokens: { code: "UNKNOWN", retryable: false },
    unknown: { code: "UNKNOWN", retryable: false },
}

/**
 * A failure of Claude's as a fault: `said` is its own account of it, kept wherever
 * a person can act on that. `limit` is what it last said of the plan's allowance,
 * which it says after the message that failed and before the turn ends.
 */
export function faultOf(error: SDKAssistantMessage["error"], said: string, limit: SDKRateLimitInfo | null): AxonEngineFault {
    if (error === "rate_limit" && limit?.status === "rejected") {
        return { code: "ALLOWANCE", message: said, retryable: false, provider: "claude", ...(limit.resetsAt !== undefined ? { resetsAt: limit.resetsAt * 1000 } : {}) }
    }
    // The program is the person's own, and a newer one may name what this SDK does not.
    const { code, retryable, plainly } = NAMED[error ?? "unknown"] ?? NAMED.unknown
    return { code: code, message: plainly ?? said, retryable: retryable, provider: "claude" }
}
