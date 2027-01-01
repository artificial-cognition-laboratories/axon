import { afterEach, describe, expect, test } from "bun:test"
import { Axon as AxonRuntime } from "@arcforge/core"
import { defineCognet } from "@arcforge/cognet"
import { KERNEL_ABI_VERSION, type AxonStimulusEntry, type CognetWake } from "@arcforge/types"

const IDENTITY = { name: "streams", version: "1.0.0", abi: KERNEL_ABI_VERSION }

/** An agent whose mind takes some streams, and notes the channel of all that each wake brought it. */
async function agent(streams?: string[]) {
    const wakes: string[][] = []
    const runtime = await AxonRuntime({ blueprint: { cognet: { ...IDENTITY, definition: defineCognet({
        ...IDENTITY,
        ...(streams ? { streams: streams } : {}),
        mode: { kind: "reactive" },
        load() {},
        async wake(wake: CognetWake) { wakes.push(wake.stimuli.map(one => one.data.channel)) },
    }) } } })
    running = runtime
    await until(() => wakes.length > 0)
    const heard: string[] = []
    runtime.bus.onAny((type, event) => { if (type.startsWith("cognet:stimulus:")) heard.push((event as AxonStimulusEntry).data.channel) })
    return {
        wakes: wakes,
        /** What anyone watching was told arrived. */
        heard: heard,
        runtime: runtime,
        see: (channel: string) => runtime.session.stimuli.ingest("cognet:stimulus:visual", { channel: channel, kind: "image", ref: { uri: "data:image/jpeg;base64,AA==", mime: "image/jpeg" } }),
    }
}
async function until(done: () => boolean) {
    for (const by = Date.now() + 2_000; !done() && Date.now() < by;) await Bun.sleep(2)
}
let running: { shutdown(): Promise<unknown> } | null = null
afterEach(async () => { await running?.shutdown(); running = null })

describe("the streams a mind takes", () => {
    test("one it doesn't take is told to whoever watches, and costs the mind nothing: no wake, nothing queued, nothing in the log", async () => {
        const { wakes, heard, runtime, see } = await agent([])
        const before = runtime.session.log.length + runtime.session.kernelLog.length + runtime.session.entries.length
        for (let i = 0; i < 1_000; i++) await see("/screen")
        await Bun.sleep(50)
        expect(heard.length).toBe(1_000)
        expect(wakes).toEqual([[]])
        expect(runtime.session.stimuli.drain()).toEqual([])
        expect(runtime.session.log.length + runtime.session.kernelLog.length + runtime.session.entries.length).toBe(before)
    })

    test("a picture someone shows it always arrives, and brings no frames along", async () => {
        const { wakes, see } = await agent([])
        await see("/screen")
        await see("terminal")
        await until(() => wakes.length > 1)
        expect(wakes.slice(1)).toEqual([["terminal"]])
    })

    test("one it names arrives with all under it, and no other that only begins the same", async () => {
        const { wakes, see } = await agent(["/screen"])
        for (const channel of ["/screen", "/screen/2", "/screenshot", "/eyes/left"]) await see(channel)
        await until(() => wakes.flat().length >= 2)
        await Bun.sleep(30)
        expect(wakes.flat()).toEqual(["/screen", "/screen/2"])
    })

    test("a mind that names none takes them all", async () => {
        const { wakes, see } = await agent()
        await see("/screen")
        await until(() => wakes.flat().length > 0)
        expect(wakes.flat()).toEqual(["/screen"])
    })

    test("a request made only of a stream it doesn't take is over, and not waited on for ever", async () => {
        const { runtime } = await agent([])
        const asked = runtime.kernel.request({ stimuli: [{ type: "cognet:stimulus:visual", data: { channel: "/screen", kind: "image", ref: { uri: "data:image/jpeg;base64,AA==", mime: "image/jpeg" } } }] })
        expect(await Promise.race([asked.then(() => "over"), Bun.sleep(1_000).then(() => "waiting")])).toBe("over")
    })
})
