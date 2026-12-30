import { err, isAxonError } from "@arcforge/err"
import { rebuild } from "../fault"
import { lines } from "./lines"

type Fault = Parameters<typeof rebuild>[1]
type Line<T> = { value: T } | { end: true } | ({ error: string } & Fault)

/**
 * Follow — any verb that streams, as the values it yields. Ends when the verb does, throws what it
 * threw, and throws DAEMON_CONNECTION_LOST when the daemon went without finishing it.
 */
export function Follow(opts: { socket: string }) {
    return async function* follow<T>(path: readonly string[], arg: unknown, signal?: AbortSignal): AsyncGenerator<T> {
        const lost = (cause?: unknown) => err("DAEMON_CONNECTION_LOST", { detail: `the daemon went away during ${path.join(".")}`, context: { verb: path.join(".") }, cause: cause })
        try {
            const sent = lines({ socket: opts.socket, path: path, arg: arg, refused: text => rebuild(path, JSON.parse(text) as Fault), ...(signal ? { signal: signal } : {}) })
            for await (const line of sent as AsyncGenerator<Line<T>>) {
                if ("error" in line) throw rebuild(path, line)
                if ("end" in line) return
                yield line.value
            }
        } catch (cause) {
            // The reader stopped listening, which is not a failure.
            if (signal?.aborted) return
            throw isAxonError(cause) ? cause : lost(cause)
        }
        if (!signal?.aborted) throw lost()
    }
}

export type FollowT = ReturnType<typeof Follow>
