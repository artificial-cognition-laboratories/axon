import type { AxonEngineDriver, AxonEngineRawEvent, AxonEngineRequest } from "@arcforge/types"
import { failure } from "./fault"

/** How long a reply may go silent before it is given up on. Between events, never across the call: a model thinking for minutes is working. */
const SILENCE_MS = 90_000

/** Read per call: a test sets it after this module has loaded. */
const silenceMs = (): number => Number(process.env.AXON_STREAM_IDLE_MS) || SILENCE_MS

/**
 * A driver's reply, given up on when it goes quiet.
 *
 * A connection can stay open with nobody sending. Nothing else would ever end
 * that wait: no driver can tell a provider that is thinking from one that is
 * gone. The request is stopped too, so that trying again is a fresh call and
 * not a second reader of a dead one.
 */
export async function* steady(driver: AxonEngineDriver, request: AxonEngineRequest): AsyncGenerator<AxonEngineRawEvent> {
    const quiet = new AbortController()
    const events = driver.stream({ ...request, signal: request.signal ? AbortSignal.any([request.signal, quiet.signal]) : quiet.signal })
    try {
        for (;;) {
            const next = await within(events.next())
            if (next.done) return
            yield next.value
        }
    } finally {
        quiet.abort()
        // Not awaited: one that is stuck never comes back from this either.
        void events.return(undefined).catch(() => {})
    }
}

async function within<T>(next: Promise<T>): Promise<T> {
    const ms = silenceMs()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
        return await Promise.race([next, new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(failure({ code: "TRANSPORT", message: `The model sent nothing for ${Math.round(ms / 1000)} seconds.`, retryable: true, provider: "engine" })), ms)
        })])
    } finally {
        clearTimeout(timer)
    }
}
