import { describe, expect, it } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Boot } from "../../lifecycle"

describe("Boot", () => {
    it("refuses a root with no agent in it, before anything serves", async () => {
        // An image built without `COPY . /agent` (or run without the volume)
        // must fail at boot with a named error, not open a port onto nothing.
        const empty = await mkdtemp(join(tmpdir(), "axon-boot-empty-"))
        try {
            await expect(Boot({ agentRoot: empty, port: 0 })).rejects.toMatchObject({ code: "AX-BLUEPRINT-003" })
        } finally {
            await rm(empty, { recursive: true, force: true })
        }
    })
})
