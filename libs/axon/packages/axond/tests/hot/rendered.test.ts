import { describe, expect, it } from "bun:test"
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ModelAdapter } from "../../src/models/adapter"
import { Rendered } from "../../src/models/rendered"

/** An adapter that counts its renders and answers with the text it was given. */
function Counting() {
    let renders = 0
    const adapter: ModelAdapter = {
        runtime: "kokoro",
        claims: () => true,
        async load() {
            const speak = async (input: unknown) => { renders++; return { said: (input as { text: string }).text } }
            return { bytes: 1, engine: "transform", transform: speak, run: speak, async unload() {} }
        },
    }
    return { adapter: adapter, get renders() { return renders } }
}

describe("rendered", () => {
    it("renders a phrase once, and answers it from disk after, across loads", async () => {
        const dir = mkdtempSync(join(tmpdir(), "rendered-"))
        const counting = Counting()
        const kept = Rendered({ adapter: counting.adapter, dir: dir, renderer: () => "kokoro-js@1" })
        const first = await kept.load("/weights/kokoro")
        expect(await first.transform!({ text: "Hey!" })).toEqual({ said: "Hey!" })
        const again = await kept.load("/weights/kokoro")
        expect(await again.run!({ text: "Hey!" })).toEqual({ said: "Hey!" })
        expect(counting.renders).toBe(1)
        expect(readdirSync(dir).filter(name => name.endsWith(".part"))).toEqual([])
    })

    it("renders again for another input, weight, or renderer version", async () => {
        const dir = mkdtempSync(join(tmpdir(), "rendered-"))
        const counting = Counting()
        const one = await Rendered({ adapter: counting.adapter, dir: dir, renderer: () => "kokoro-js@1" }).load("/weights/a")
        await one.transform!({ text: "Hey!" })
        await one.transform!({ text: "Hi!" })
        await (await Rendered({ adapter: counting.adapter, dir: dir, renderer: () => "kokoro-js@1" }).load("/weights/b")).transform!({ text: "Hey!" })
        await (await Rendered({ adapter: counting.adapter, dir: dir, renderer: () => "kokoro-js@2" }).load("/weights/a")).transform!({ text: "Hey!" })
        expect(counting.renders).toBe(4)
    })

    it("fails loudly on a rendition it cannot read", async () => {
        const dir = mkdtempSync(join(tmpdir(), "rendered-"))
        const counting = Counting()
        const kept = await Rendered({ adapter: counting.adapter, dir: dir, renderer: () => "kokoro-js@1" }).load("/weights/a")
        await kept.transform!({ text: "Hey!" })
        writeFileSync(join(dir, readdirSync(dir)[0]!), "{torn")
        await expect(kept.transform!({ text: "Hey!" })).rejects.toThrow("cannot be read")
    })
})
