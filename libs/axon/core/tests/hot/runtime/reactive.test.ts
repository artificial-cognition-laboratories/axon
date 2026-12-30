import { afterEach, describe, expect, test } from "bun:test"
import { Axon as AxonRuntime } from "@arcforge/core"
import { defineCognet } from "@arcforge/cognet"
import { KERNEL_ABI_VERSION, type CognetWake } from "@arcforge/types"

const IDENTITY = { name: "reactive", version: "1.0.0", abi: KERNEL_ABI_VERSION }

/** An agent whose mind only notes what each wake brought it. */
async function agent() {
    const wakes: string[][] = []
    const runtime = await AxonRuntime({ blueprint: { cognet: { ...IDENTITY, definition: defineCognet({
        ...IDENTITY,
        mode: { kind: "reactive" },
        load() {},
        async wake(wake: CognetWake) { wakes.push(wake.stimuli.map(one => (one.data as { content: string }).content)) },
    }) } } })
    running = runtime
    await until(() => wakes.length > 0)
    return { wakes: wakes, hear: (content: string) => runtime.session.stimuli.ingest("cognet:stimulus:text", { channel: "terminal", content: content }) }
}
/** Give a busy machine time. What never comes fails where it is looked for. */
async function until(done: () => boolean) {
    for (const by = Date.now() + 2_000; !done() && Date.now() < by;) await Bun.sleep(2)
}
let running: { shutdown(): Promise<unknown> } | null = null
afterEach(async () => { await running?.shutdown(); running = null })

describe("a reactive mind", () => {
    test("is woken once to make ready, and then not at all while nothing arrives", async () => {
        const { wakes } = await agent()
        expect(wakes).toEqual([[]])
        await Bun.sleep(150)
        expect(wakes.length).toBe(1)
    })

    test("is woken for what arrives, with it in hand, every time", async () => {
        const { wakes, hear } = await agent()
        for (const [at, word] of ["one", "two", "three"].entries()) {
            await hear(word)
            await until(() => wakes.length >= at + 2)
        }
        expect(wakes.slice(1)).toEqual([["one"], ["two"], ["three"]])
    })

    test("loses nothing said all at once", async () => {
        const { wakes, hear } = await agent()
        await Promise.all(["a", "b", "c"].map(hear))
        await until(() => wakes.flat().length >= 3)
        expect(wakes.flat().toSorted()).toEqual(["a", "b", "c"])
    })
})
