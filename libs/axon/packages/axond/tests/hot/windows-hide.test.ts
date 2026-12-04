import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"

/**
 * Every process Axon starts says whether Windows hides it: `windowsHide: true`.
 *
 * On Windows a console program started by a process with no console of its
 * own (the daemon runs detached) gets a NEW console window. Without the flag,
 * every `nvidia-smi` sample, `bun install` and probe flashed a window on the
 * first Windows user's screen, over and over while a model downloaded. The
 * flag is a no-op elsewhere, so it is required on every call, Linux-only
 * tools included.
 *
 * `windowsHide: false` is the one deliberate exception, for a launch whose
 * whole point is a window (the sign-in browser, the user's editor): Windows
 * passes the flag on as "start hidden", and some GUI programs obey it.
 *
 * Read from source rather than mocked: a launch nobody calls in a test is
 * exactly the one that slips through.
 */

const REPO = join(import.meta.dir, "../../../../../..")
const ROOTS = ["libs/axon", "apps/tui"].map(root => join(REPO, root))
const SKIP_DIRS = new Set(["node_modules", "dist", "tests", "test", ".output", "artifacts"])

describe("process launches", () => {
    test("every one states windowsHide", () => {
        const missing = ROOTS.flatMap(root => sources(root)).flatMap(file => unhidden(file))
        expect(missing).toEqual([])
    })
})

function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? [] : sources(path)
        if (!/\.(ts|mts|vue)$/.test(entry.name) || /\.(test|spec)\.ts$/.test(entry.name)) return []
        return [path]
    })
}

/** `file:line` of each launch in the file whose arguments never state windowsHide. */
function unhidden(file: string): string[] {
    const text = readFileSync(file, "utf-8")
    const names = launchers(text)
    if (names.length === 0) return []
    const call = new RegExp(`(?<![\\w.])(${names.map(escape).join("|")})\\(`, "g")
    const found: string[] = []
    for (const match of text.matchAll(call)) {
        const start = match.index! + match[0].length
        const line = text.slice(text.lastIndexOf("\n", match.index!) + 1, match.index!)
        if (/^\s*(\/\/|\*)/.test(line) || /\bfunction\s*$/.test(line)) continue
        if (!/windowsHide:\s*(true|false)\b/.test(argumentsFrom(text, start))) {
            found.push(`${relative(REPO, file)}:${text.slice(0, match.index!).split("\n").length}`)
        }
    }
    return found
}

/** The names this file starts processes by: Bun's, child_process's as imported, and aliases of either. */
function launchers(text: string): string[] {
    const names = ["Bun.spawn", "Bun.spawnSync"]
    for (const imported of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*["'](?:node:)?child_process["']/g)) {
        for (const part of imported[1]!.split(",")) {
            const [name, alias] = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)
            if (name && /^(spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)$/.test(name)) names.push(alias ?? name)
        }
    }
    for (const alias of text.matchAll(/const\s+(\w+)\s*=[^\n;]*\bBun\.spawn(?:Sync)?\b(?!\()/g)) names.push(alias[1]!)
    return names
}

/** The text of a call's arguments, up to its matching close paren. */
function argumentsFrom(text: string, start: number): string {
    let depth = 1
    for (let i = start; i < text.length; i++) {
        if (text[i] === "(") depth++
        else if (text[i] === ")" && --depth === 0) return text.slice(start, i)
    }
    return text.slice(start)
}

function escape(name: string): string {
    return name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}
