import { err, type AxonError, type AxonErrorCode } from "@arcforge/err"
import type { AxonEngineFault, AxonEngineFaultCode } from "@arcforge/types"

/** What a person can put right, by what the provider said was wrong. Anything else is ours to look into. */
const ERRORS: Partial<Record<AxonEngineFaultCode, AxonErrorCode>> = {
    AUTH_NOT_CONNECTED: "ENGINE_NOT_CONNECTED",
    AUTH: "ENGINE_AUTH_FAILED",
    RATE_LIMIT: "ENGINE_RATE_LIMITED",
    ALLOWANCE: "ENGINE_ALLOWANCE_SPENT",
    MODEL_UNAVAILABLE: "ENGINE_PIN_UNAVAILABLE",
    QUOTA: "ENGINE_QUOTA_EXHAUSTED",
    INVALID_REQUEST: "ENGINE_REQUEST_REJECTED",
    TRANSPORT: "ENGINE_UNREACHABLE",
}

/** A provider's failure as the error to show for it, in its own words — or null when it is not one a person can act on. */
export function faulted(fault: AxonEngineFault, cause?: unknown): AxonError | null {
    const code = ERRORS[fault.code]
    return code ? err(code, { detail: fault.message, context: { ...fault }, ...(cause !== undefined ? { cause: cause } : {}) }) : null
}
