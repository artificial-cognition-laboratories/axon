import { expect, it } from "bun:test"
import { join } from "node:path"
import { Link } from "../../src/models/hosted/link"

const host = () => Link({ name: "echo" }).start([process.execPath, join(import.meta.dir, "fixtures/echo-host.ts")])

it("answers each request, typed arrays crossing whole", async () => {
    const echo = host()
    expect(await echo.send({ op: "call", input: { samples: new Float32Array(512) } })).toBe(512)
    expect(await echo.send({ op: "call", input: {} })).toBe("call")
    echo.stop()
})

it("revives a failure as the same structured error", async () => {
    const echo = host()
    await expect(echo.send({ op: "call", input: { fail: true } })).rejects.toMatchObject({ code: expect.any(String), message: expect.stringContaining("refused") })
    echo.stop()
})

it("fails every call, waiting or later, once the process is gone", async () => {
    const echo = host()
    await expect(echo.send({ op: "call", input: { exit: true } })).rejects.toThrow(/exited with code 3/)
    await expect(echo.send({ op: "call", input: {} })).rejects.toThrow(/exited with code 3/)
})

it("fails calls after an unload", async () => {
    const echo = host()
    echo.stop()
    await expect(echo.send({ op: "call", input: {} })).rejects.toThrow(/was unloaded/)
})
