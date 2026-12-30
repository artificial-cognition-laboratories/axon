import { afterEach, expect, test } from "bun:test"
import type { AxonEngineDriver, AxonEngineRequest } from "@arcforge/types"
import { steady } from "../../src/shared"

afterEach(() => { delete process.env.AXON_STREAM_IDLE_MS })
const REQUEST: AxonEngineRequest = { messages: [{ role: "user", content: "hi" }] }

/** Says a word, then one more after each wait. */
function driver(waits: number[]): AxonEngineDriver & { stopped(): boolean } {
    let signal: AbortSignal | undefined
    return {
        stopped: () => signal?.aborted === true,
        async *stream(request) {
            signal = request.signal
            for (const wait of [0, ...waits]) {
                await Bun.sleep(wait)
                yield { type: "text:delta", content: "." }
            }
        },
    }
}
async function read(from: AxonEngineDriver): Promise<number> {
    let count = 0
    for await (const _ of steady(from, REQUEST)) count++
    return count
}

test("a reply that goes silent is given up on, as something worth trying again, and its request is stopped", async () => {
    process.env.AXON_STREAM_IDLE_MS = "30"
    const quiet = driver([5_000])
    await expect(read(quiet)).rejects.toMatchObject({ fault: { code: "TRANSPORT", retryable: true } })
    expect(quiet.stopped()).toBe(true)
})

test("one that is only slow is not: silence is counted between pieces, not across the reply", async () => {
    process.env.AXON_STREAM_IDLE_MS = "60"
    expect(await read(driver([25, 25, 25, 25]))).toBe(5)
})
