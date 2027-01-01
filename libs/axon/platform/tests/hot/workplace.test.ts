import { afterEach, expect, test } from "bun:test"
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sessionOpening, workplace } from "../../src/build/runtime"

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function setup() {
    const root = mkdtempSync(join(tmpdir(), "workplace-"))
    dirs.push(root)
    const file = join(root, ".agent/data/sessions/one.jsonl")
    mkdirSync(join(file, ".."), { recursive: true })
    const folder = (name: string): string => { const path = join(root, name); mkdirSync(path); return path }
    const write = (type: string, data: object): void => appendFileSync(file, `${JSON.stringify({ type: type, data: data })}\n`)
    return { root: root, file: file, folder: folder, booted: (workspace?: string) => write("axon:boot:start", { workspace: workspace }), said: () => write("cognet:stimulus:text", { content: "héllo" }), filled: () => write("axon:usage", { filler: "é".repeat(100_000) }) }
}

test("a new session works where it's asked to", () => {
    const { root } = setup()
    expect(workplace.of({ root: root, session: "one", workspace: "/anywhere" })).toBe("/anywhere")
})

test("a session taken up from elsewhere works where it was first spoken to", () => {
    const { root, folder, booted, said, filled } = setup()
    const [first, second] = [folder("first"), folder("second")]
    booted(first); filled(); booted(second); said()
    // Taken up in the wrong place once, as they all were.
    booted(first)
    expect(workplace.of({ root: root, session: "one", workspace: "/anywhere" })).toBe(second)
})

test("only one nobody has spoken to can be put somewhere else", () => {
    const { root, folder, booted, said } = setup()
    const [first, second] = [folder("first"), folder("second")]
    booted(first)
    expect(workplace.of({ root: root, session: "one", relocate: second })).toBe(second)
    expect(() => workplace.of({ root: root, session: "one", relocate: join(root, "none") })).toThrow("there is no folder")
    said()
    expect(() => workplace.of({ root: root, session: "one", relocate: second })).toThrow("has been spoken to")
})

test("a folder that is gone is said to be, rather than another taken for it", () => {
    const { root, booted, said } = setup()
    booted(join(root, "none")); said()
    expect(() => workplace.of({ root: root, session: "one", workspace: root })).toThrow("there is no folder")
})

test("a log from before folders were written down has none", () => {
    const { root, file, booted, said } = setup()
    booted(); said()
    expect(sessionOpening(file)).toEqual({ workspace: null, spoken: true })
    expect(workplace.of({ root: root, session: "one", workspace: "/anywhere" })).toBe("/anywhere")
})
