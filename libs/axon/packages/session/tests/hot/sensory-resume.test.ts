import { describe, expect, it } from "bun:test"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SensoryRing } from "../../src/sensory"

/** A line of about `size` bytes, named so it can be told apart. */
const entry = (name: number, size: number) => ({ name: name, pad: "x".repeat(size) })

describe("a sensory ring that resumes a session", () => {
    it("goes on after what an earlier run left, and still keeps to its bound", async () => {
        const root = await mkdtemp(join(tmpdir(), "axon-sensory-"))
        try {
            const dir = join(root, "sensory", "s")
            // A run before a restart: four segments' worth, each of them full.
            const before = SensoryRing({ root: root, sessionId: "s", maxBytes: 40 * 1024 * 1024 })
            for (let name = 0; name < 4; name++) await before.record(entry(name, 8 * 1024 * 1024 - 64))
            const left = (await readdir(dir)).sort()
            expect(left.length).toBe(4)

            // The agent restarted: a new ring on the same session.
            const after = SensoryRing({ root: root, sessionId: "s", maxBytes: 40 * 1024 * 1024 })
            for (let name = 4; name < 10; name++) await after.record(entry(name, 8 * 1024 * 1024 - 64))

            const now = (await readdir(dir)).sort()
            // Newest written is newest by name, which is how a reader finds the live end.
            const read = (await after.read()) as Array<{ name: number }>
            expect(read.at(-1)!.name).toBe(9)
            expect(read.map(one => one.name)).toEqual([...read.map(one => one.name)].sort((a, b) => a - b))
            // And what the earlier run left counts against the bound.
            expect(now.length).toBeLessThanOrEqual(5)
            expect(now).not.toContain(left[0])
        } finally {
            await rm(root, { recursive: true, force: true })
        }
    })
})
