import { describe, expect, test } from "bun:test"
import { buf } from "../../src/build/blueprint/cognet/schema/buf"

describe("the schema compiler", () => {
    test("runs on a machine with no Node", () => {
        const run = Bun.spawnSync([buf(), "--version"], { env: { PATH: "" } })
        expect(run.exitCode).toBe(0)
        expect(run.stdout.toString().trim()).toMatch(/^\d+\.\d+\.\d+$/)
    })

    test("says which program is missing where it is not built for the machine", () => {
        expect(() => buf("plan9", "mips")).toThrow("@bufbuild/buf-plan9-mips/bin/buf is not installed")
    })
})
