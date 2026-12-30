import { err } from "@arcforge/err"
import type { AxonEngineRawEvent } from "@arcforge/types"
import { lines } from "./lines"

/** Read and validate the daemon's conversational inference stream. */
export function Receiver(opts: { socket: string }) {
    async function* stream(input: unknown, signal?: AbortSignal): AsyncGenerator<AxonEngineRawEvent> {
        let done = false
        const frames = lines({ socket: opts.socket, path: ["models", "stream"], arg: input, ...(signal ? { signal: signal } : {}),
            refused: text => err("MODEL_RUN_FAILED", { detail: `daemon does not support conversational streaming: ${text}` }) })
        for await (const frame of frames) {
            if (!frame || typeof frame !== "object") throw err("MODEL_RUN_FAILED", { detail: "invalid daemon stream frame" })
            if ("error" in frame) throw err("MODEL_RUN_FAILED", { detail: String(frame.error) })
            if ("end" in frame && frame.end === true) {
                if (!done) throw err("MODEL_RUN_FAILED", { detail: "daemon stream ended without a response" })
                return
            }
            if (!("value" in frame) || !isEvent(frame.value) || done) throw err("MODEL_RUN_FAILED", { detail: "invalid daemon inference event" })
            done = frame.value.type === "done"
            yield frame.value
        }
        throw err("MODEL_RUN_FAILED", { detail: "daemon inference stream disconnected before completion" })
    }
    return { stream: stream }
}

function isEvent(value: unknown): value is AxonEngineRawEvent {
    if (!value || typeof value !== "object" || !("type" in value)) return false
    if (value.type === "text:delta" || value.type === "thinking:delta") return "content" in value && typeof value.content === "string"
    if (value.type !== "done" || !("response" in value)) return false
    const response = value.response
    if (!response || typeof response !== "object" || !("text" in response) || typeof response.text !== "string"
        || !("stopReason" in response) || !["end", "length", "abort"].includes(String(response.stopReason)) || !("meta" in response)) return false
    const meta = response.meta
    return !!meta && typeof meta === "object" && "provider" in meta && typeof meta.provider === "string"
        && "model" in meta && typeof meta.model === "string" && "durationMs" in meta && typeof meta.durationMs === "number"
}
