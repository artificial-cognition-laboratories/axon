import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Declared, Runtime } from "../../src/build/blueprint/cognet"

const RUNTIME = resolve(import.meta.dir, "../../../cognet")

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "axon-runtime-")) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

function install(): void {
    mkdirSync(join(root, "node_modules", "@arcforge"), { recursive: true })
    symlinkSync(RUNTIME, join(root, "node_modules", "@arcforge", "cognet"))
}

describe("the runtime installed for a project", () => {
    it("is found by the process that looked before it was installed", () => {
        expect(() => Runtime({ root: root }).find("interfaces/chat@1")).toThrow("not installed")
        install()
        expect(Runtime({ root: root }).find("interfaces/chat@1")).toEndWith("interfaces/chat@1.interface.ts")
        expect(Runtime({ root: root }).file("proto/cognet.proto")).toEndWith("cognet.proto")
    })

    it("says a file it does not export is not there", () => {
        install()
        expect(Runtime({ root: root }).find("interfaces/chat@99")).toBeNull()
        expect(() => Runtime({ root: root }).file("nothing.txt")).toThrow("does not export nothing.txt")
    })
})

describe("a cognet prepared by itself", () => {
    it("has the schemas of the components it declares", async () => {
        install()
        mkdirSync(join(root, "types"))
        writeFileSync(join(root, "package.json"), JSON.stringify({ name: "@axon/alone", version: "0.1.0" }))
        writeFileSync(join(root, "cognet.config.ts"), `export default defineCognet({ mode: { kind: "invocation" }, uses: { main: { interface: "chat@1" } } })\n`)
        writeFileSync(join(root, "types", "mind.components.ts"), "export interface Mood { calm: boolean }\n")
        await Declared({ root: root }).generate()
        const written = join(root, ".cognet", "cognet", "schema")
        expect(existsSync(written)).toBe(true)
        expect(readdirSync(written, { recursive: true }).join("\n")).toContain("mind")
    })
})
