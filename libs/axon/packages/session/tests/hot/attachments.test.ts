import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync } from "node:fs"
import { rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Attachments } from "../../src/index"

const CLIP = { bytes: new Uint8Array([1, 2, 3]), mime: "audio/wav", durationMs: 900 }

test("what went with a message is found again by it, and a fork's copy outlives the original", async () => {
    const root = mkdtempSync(join(tmpdir(), "attachments-"))
    const one = Attachments({ root: root, sessionId: "one" })
    expect(await one.list()).toEqual([])
    const clip = await one.keep(CLIP)
    await one.sent({ at: 5, words: "hello", attachments: [clip] })
    expect(await one.list()).toEqual([{ at: 5, words: "hello", attachments: [{ path: clip.path, mime: "audio/wav", bytes: 3, durationMs: 900 }] }])

    await one.copy("two")
    await rm(join(root, "attachments", "one"), { recursive: true })
    const [copied] = await Attachments({ root: root, sessionId: "two" }).list()
    expect(copied!.attachments[0]!.path).toStartWith(join(root, "attachments", "two"))
    expect([...readFileSync(copied!.attachments[0]!.path)]).toEqual([1, 2, 3])
})

test("copying a session nothing was attached to makes nothing", async () => {
    const root = mkdtempSync(join(tmpdir(), "attachments-"))
    await Attachments({ root: root, sessionId: "one" }).copy("two")
    expect(existsSync(join(root, "attachments"))).toBe(false)
})
