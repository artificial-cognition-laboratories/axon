import { Axon } from "../../setup/axon"
import { Mock } from "@arcforge/engines"

/** An `output` type is checked before anything is asked: a bad one throws at the caller's own line, with no inference spent. What holds the answer to it is in tests/hot/runtime/shape.test.ts. */
describe("Structured output", () => {
    it("rejects a malformed output type without calling the model", async () => {
        let calls = 0
        const runtime = await Axon({
            blueprint: { config: { providers: [Mock(() => { calls++; return "hi" })] } },
        })

        await expect(
            runtime.axon.request({ prompt: "anything", output: "{ files: number" })
        ).rejects.toThrow()

        // The whole point: no inference was spent on a request that could
        // never have been satisfied.
        expect(calls).toBe(0)

        await runtime.shutdown()
    })

    it("rejects an output type naming something that does not exist", async () => {
        const runtime = await Axon({ blueprint: { config: { providers: [Mock({ hello: "hi" })] } } })

        await expect(
            runtime.axon.request({ prompt: "x", output: "{ issues: NoSuchType[] }" })
        ).rejects.toThrow()

        await runtime.shutdown()
    })
})
