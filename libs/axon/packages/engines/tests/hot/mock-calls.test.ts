import { expect, test } from "bun:test"
import type { AxonEngineMessage, AxonEngineRequest, AxonEngineResponse } from "@arcforge/types"
import { Mock, run } from "../../src/mock"

const RUN = { name: "run", description: "Run code.", input: { type: "object" } }
const mock = Mock({ "/sum": [run("1 + 1"), "that was two"] }, 0)

async function reply(messages: AxonEngineMessage[], tools?: AxonEngineRequest["tools"]): Promise<AxonEngineResponse> {
    for await (const event of mock.create({} as never).stream({ messages: messages, ...(tools ? { tools: tools } : {}) })) if (event.type === "done") return event.response
    throw new Error("it never finished")
}

test("offered tools, it calls for its code, and goes on from the result in plain words", async () => {
    const said: AxonEngineMessage = { role: "user", content: "/sum" }
    const first = await reply([said], [RUN])
    expect(first.calls?.map(call => JSON.parse(call.input))).toEqual([{ code: "1 + 1" }])
    const second = await reply([
        said,
        { role: "assistant", content: "", replay: first.replay },
        { role: "user", content: "", results: [{ id: first.calls![0]!.id, name: "run", ok: true, text: "2" }] },
    ], [RUN])
    expect(second.calls).toBeUndefined()
    expect(second.text).toBe("that was two")
})

test("offered none, it writes blocks, as it always has", async () => {
    expect((await reply([{ role: "user", content: "/sum" }])).text).toContain("<script>1 + 1</script>")
})
