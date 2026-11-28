import { expect, test } from "bun:test"
import { mkdtempSync, writeFileSync, utimesSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { vstr } from "../../src/index"

const dir = mkdtempSync(join(tmpdir(), "vstr-cache-"))
const file = join(dir, "page.vue")

test("a cached render shows this call's context, not the first call's", async () => {
    writeFileSync(file, "<template><p>{{ scope.n }}</p></template>")
    expect(await vstr(file, { context: { scope: { n: 1 } } }).render({})).toContain("1")
    expect(await vstr(file, { context: { scope: { n: 2 } } }).render({})).toContain("2")
})

test("an edited file recompiles", async () => {
    const scope = { n: 1 }
    writeFileSync(file, "<template><p>before {{ scope.n }}</p></template>")
    expect(await vstr(file, { context: { scope: scope } }).render({})).toContain("before")
    writeFileSync(file, "<template><p>after {{ scope.n }}</p></template>")
    utimesSync(file, new Date(), new Date(Date.now() + 5000))
    expect(await vstr(file, { context: { scope: scope } }).render({})).toContain("after")
})
