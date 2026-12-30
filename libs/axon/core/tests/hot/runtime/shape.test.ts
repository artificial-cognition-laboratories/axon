import { afterEach, describe, expect, test } from "bun:test"
import { Axon as AxonRuntime } from "@arcforge/core"
import { defineCognet } from "@arcforge/cognet"
import { err } from "@arcforge/err"
import { KERNEL_ABI_VERSION, type AxonEntry, type AxonRunResult, type CognetWake, type KernelAbi } from "@arcforge/types"

const IDENTITY = { name: "shaped", version: "1.0.0", abi: KERNEL_ABI_VERSION }

let running: { shutdown(): Promise<unknown> } | null = null
afterEach(async () => { await running?.shutdown(); running = null })

/** An agent whose mind answers its nth message by running the nth list of code, and says "ok" after. */
async function agent(turns: string[][]) {
    const heard: string[] = []
    const results: AxonRunResult[] = []
    let abi: KernelAbi | null = null
    const runtime = await AxonRuntime({ blueprint: { cognet: { ...IDENTITY, definition: defineCognet({
        ...IDENTITY,
        mode: { kind: "reactive" },
        load(kernel) { abi = kernel },
        async wake({ stimuli, signal }: CognetWake) {
            for (const one of stimuli) {
                heard.push((one.data as { content: string }).content)
                for (const code of turns[heard.length - 1] ?? []) if (!signal.aborted) results.push(await abi!.run(code))
                await abi!.output("cognet:output:text", { channel: "terminal", content: "ok" })
                abi!.emit("cognet:settled", { seqs: [one.time.seq] })
            }
        },
    }) } } })
    running = runtime
    return { axon: runtime.axon, heard: heard, results: results }
}
const FILES = "{ files: number }"

describe("an answer asked for as a type", () => {
    test("is the value the model declared, and the model was told the type", async () => {
        const { axon, heard } = await agent([["const result = { files: 3 }"]])
        const { text } = await axon.request({ prompt: "count", output: FILES })
        expect(JSON.parse(text)).toEqual({ files: 3 })
        expect(heard[0]).toStartWith("count")
        expect(heard[0]).toContain("declare const result: { files: number }")
    })

    test("code that does not fit never runs, says why, and can be put right in the same turn", async () => {
        const { axon, results } = await agent([["console.log('ran'); const result = { files: 'three' }", "const result = { files: 4 }"]])
        const { text } = await axon.request({ prompt: "count", output: FILES })
        expect(JSON.parse(text)).toEqual({ files: 4 })
        expect(results[0]).toMatchObject({ ok: false, stdout: [], error: { message: expect.stringContaining("not assignable to type 'number'") } })
    })

    test("prose alone is asked again, and throws once the attempts are spent", async () => {
        const { axon, heard } = await agent([])
        await expect(axon.request({ prompt: "count", output: FILES, retries: 1 })).rejects.toMatchObject({ code: "AX-OUTPUT-002" })
        expect(heard.length).toBe(2)
    })

    test("a model that keeps getting it wrong is stopped at its last attempt", async () => {
        const { axon, results } = await agent([Array(9).fill("const result = 'no'")])
        await expect(axon.request({ prompt: "count", output: FILES, retries: 2 })).rejects.toMatchObject({ code: "AX-OUTPUT-002" })
        expect(results.length).toBe(3)
    })

    test("a stream is held to it too, and the next request is not", async () => {
        const { axon, heard } = await agent([[], ["const result = 'anything'"]])
        const seen: AxonEntry[] = []
        await expect((async () => { for await (const one of axon.stream({ prompt: "count", output: FILES, retries: 0 }).stream) seen.push(one) })()).rejects.toMatchObject({ code: "AX-OUTPUT-002" })
        expect(seen.length).toBeGreaterThan(0)
        expect((await axon.request("plain")).text).toBe("ok")
        expect(heard[1]).toBe("plain")
    })

    test("two at once each get their own", async () => {
        const { axon } = await agent([["const result = 1"], ["const result = 'two'"]])
        const [one, two] = await Promise.all([axon.request({ prompt: "a", output: "number" }), axon.request({ prompt: "b", output: "string" })])
        expect([one.text, two.text]).toEqual(["1", '"two"'])
    })
})

test("a request the mind gives up on throws what went wrong, and a typed one does not ask again", async () => {
    let abi: KernelAbi | null = null
    let asked = 0
    const runtime = await AxonRuntime({ blueprint: { cognet: { ...IDENTITY, definition: defineCognet({
        ...IDENTITY,
        mode: { kind: "reactive" },
        load(kernel) { abi = kernel },
        async wake({ stimuli }: CognetWake) {
            for (const one of stimuli) {
                asked++
                if (asked === 1) err("ENGINE_RATE_LIMITED")
                abi!.emit("cognet:settled", { seqs: [one.time.seq], failed: true })
            }
        },
    }) } } })
    running = runtime
    await expect(runtime.axon.request("hello")).rejects.toMatchObject({ code: "AX-PROVIDER-003" })
    await expect(runtime.axon.request({ prompt: "count", output: FILES })).rejects.toMatchObject({ code: "AX-PROVIDER-007" })
    expect(asked).toBe(2)
})
