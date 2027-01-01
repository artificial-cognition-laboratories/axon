import type { AxonEngineFault, AxonEngineFaultCode } from "@arcforge/types"

export type Failure = { message: string; codexErrorInfo: unknown }

/** One stretch of time the person's plan allows so much in. */
type Window = { usedPercent: number; resetsAt: number | null }
/** What Codex says of the plan as it changes: what is left out is as it was. */
export type Limits = { primary?: Window | null; secondary?: Window | null }

/** What Codex calls each thing that goes wrong, as what every provider's failures are called. */
const NAMED: Readonly<Record<string, { code: AxonEngineFaultCode; retryable: boolean }>> = {
    unauthorized: { code: "AUTH", retryable: false },
    usageLimitExceeded: { code: "ALLOWANCE", retryable: false },
    rateLimitExceeded: { code: "RATE_LIMIT", retryable: true },
    apiKeySpendLimitExceeded: { code: "QUOTA", retryable: false },
    projectSpendLimitExceeded: { code: "QUOTA", retryable: false },
    organizationSpendLimitExceeded: { code: "QUOTA", retryable: false },
    badRequest: { code: "INVALID_REQUEST", retryable: false },
    modelNotFound: { code: "INVALID_REQUEST", retryable: false },
    contextWindowExceeded: { code: "INVALID_REQUEST", retryable: false },
    serverOverloaded: { code: "TRANSPORT", retryable: true },
    internalServerError: { code: "TRANSPORT", retryable: true },
    httpConnectionFailed: { code: "TRANSPORT", retryable: true },
    responseStreamConnectionFailed: { code: "TRANSPORT", retryable: true },
    responseStreamDisconnected: { code: "TRANSPORT", retryable: true },
    responseTooManyFailedAttempts: { code: "TRANSPORT", retryable: true },
}

/** A failure of Codex's as a fault, in its own words but where those assume its own screen. */
export function faultOf(failure: Failure | null, limits: Limits): AxonEngineFault {
    const info = failure?.codexErrorInfo
    // One that carries more than its name is an object with that name for a key.
    const name = typeof info === "string" ? info : typeof info === "object" && info !== null ? Object.keys(info)[0] ?? "" : ""
    const { code, retryable } = NAMED[name] ?? { code: "UNKNOWN" as const, retryable: false }
    const resetsAt = code === "ALLOWANCE" ? reset(limits) : null
    return {
        code: code,
        message: name === "unauthorized"
            ? "Codex is not signed in on this machine. Run `codex` in a terminal and sign in, then try again."
            : failure?.message ?? "Codex could not finish, and did not say why",
        retryable: retryable,
        provider: "codex",
        ...(resetsAt !== null ? { resetsAt: resetsAt } : {}),
    }
}

/** When there is more, unix ms: once the last of what is used up has reset. Null when it has not said. */
function reset({ primary, secondary }: Limits): number | null {
    const spent = [primary, secondary].flatMap(window => window && window.usedPercent >= 100 && window.resetsAt !== null ? [window.resetsAt * 1000] : [])
    return spent.length ? Math.max(...spent) : null
}
