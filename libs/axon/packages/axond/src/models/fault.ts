import { err, errorMap, isAxonError, type AxonError, type AxonErrorCode } from "@arcforge/err"

/**
 * An error as it crosses to another thread or process and back: what a vision
 * worker and a hosted weight send when a request fails, revived on this side
 * into the same error.
 */
/** An error, cloneable. `key` names its entry in the error map when it was a structured one. */
export type Fault = { key?: AxonErrorCode; message: string; stack?: string }

export const fault = {
    /** An error as it crosses: its map key when structured, its message and stack always. */
    of(cause: unknown): Fault {
        if (isAxonError(cause)) {
            const key = (Object.keys(errorMap) as AxonErrorCode[]).find(name => errorMap[name].code === cause.code)
            return { ...(key ? { key: key } : {}), message: cause.message, ...(cause.stack ? { stack: cause.stack } : {}) }
        }
        if (cause instanceof Error) return { message: cause.message, ...(cause.stack ? { stack: cause.stack } : {}) }
        return { message: String(cause) }
    },

    /** The fault as an error again, on this side — the same code, the worker's stack. */
    revive(value: Fault): AxonError {
        const revived = value.key ? err(value.key, { detail: value.message }) : err(Object.assign(new Error(value.message), value.stack ? { stack: value.stack } : {}))
        if (value.stack) revived.stack = value.stack
        return revived
    },
}
