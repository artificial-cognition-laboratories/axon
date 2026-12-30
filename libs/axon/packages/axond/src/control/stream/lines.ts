import { request as httpRequest, type IncomingMessage } from "node:http"
import { socketFault } from "../caller"

export type LinesInput = {
    socket: string
    path: readonly string[]
    arg: unknown
    signal?: AbortSignal
    /** What to throw when the daemon answers with something other than a stream. */
    refused(text: string): Error
}

/** Every line a streaming verb sends, parsed, until the daemon closes the connection or the reader stops. */
export async function* lines(input: LinesInput): AsyncGenerator<unknown> {
    const { signal } = input
    signal?.throwIfAborted()
    const controller = new AbortController()
    const abort = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    const verb = input.path.join(".")
    const body = JSON.stringify({ path: input.path, arg: input.arg })
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
        const request = httpRequest({ socketPath: input.socket, path: "/", method: "POST", signal: abort,
            headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, resolve)
        request.on("error", cause => reject(abort.aborted ? cause : socketFault(cause, input.socket, verb)))
        request.end(body)
    })
    try {
        response.setEncoding("utf8")
        if (response.headers["content-type"] !== "application/x-ndjson") {
            let text = ""
            for await (const chunk of response) text += chunk
            throw input.refused(text)
        }
        // Pieces of a line still arriving, joined once it ends: one line can be megabytes, a chunk at a time.
        let pieces: string[] = []
        for await (const chunk of response) {
            const [first, ...rest] = (chunk as string).split("\n")
            pieces.push(first!)
            for (const next of rest) {
                yield JSON.parse(pieces.join(""))
                pieces = [next]
            }
        }
    } finally {
        controller.abort()
        response.destroy()
    }
}
