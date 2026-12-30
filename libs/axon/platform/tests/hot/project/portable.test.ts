import { afterEach, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Bundle } from "@arcforge/platform/build/project/bundle/bundle"
import { Manifest } from "@arcforge/platform/build/project/manifest/index"

const made: string[] = []
afterEach(async () => { await Promise.all(made.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

/** A mind of systems, linked to a checkout, packaged as it would be published. */
async function packaged(dependencies: Record<string, string>) {
    const root = await mkdtemp(join(tmpdir(), "axon-portable-"))
    made.push(root)
    const files = {
        "package.json": JSON.stringify({ name: "@test/mind", version: "1.0.0", dependencies: dependencies, overrides: { "@arcforge/types": "file:/home/someone/types" } }),
        "cognet.config.ts": "export default defineCognet({ mode: { kind: \"reactive\" } })\n",
        "src/hear.system.ts": "export default defineSystem({ run() {} })\n",
        "types/talk.components.ts": "export interface Heard { text: string }\n",
    }
    for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(join(root, path)), { recursive: true })
        await writeFile(join(root, path), text)
    }
    const { tarball } = await Bundle({ root: root, manifest: Manifest({ root: root }), modules: undefined as never, prepare: () => async () => {} }).build("cognet", "publish")
    const listed = (await Bun.$`tar -tzf ${tarball}`.quiet()).stdout.toString()
    const pkg = JSON.parse((await Bun.$`tar -xzOf ${tarball} package/package.json`.quiet()).stdout.toString())
    return { listed: listed, pkg: pkg }
}

test("a published mind brings its components, and names nothing on the machine it came from", async () => {
    const { listed, pkg } = await packaged({ "@arcforge/types": "file:/home/someone/types", h3: "^1.13.0" })
    expect(listed).toContain("package/types/talk.components.ts")
    expect(pkg.dependencies).toEqual({ h3: "^1.13.0" })
    expect(JSON.stringify(pkg)).not.toContain("/home/someone")
})

test("a link to anything but the framework is refused, by name", async () => {
    await expect(packaged({ "@me/thing": "file:../thing" })).rejects.toThrow(/@me\/thing/)
})
