import { existsSync, readFileSync, realpathSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { err } from "@arcforge/err"

/**
 * Runtime — the `@arcforge/cognet` installed for a project, and the files it exports.
 *
 * Found on disk rather than through `Bun.resolveSync`, because Bun's resolver
 * caches directory lookups for the life of the process: a process that
 * resolved from `root` before its install (the TUI, Fleet, the test runner,
 * a first `axon prepare` — anything that installs and then compiles) is told
 * the package does not exist after it does.
 */
export function Runtime(opts: { root: string }) {
    function installed(): string {
        for (let dir = resolve(opts.root); ; dir = dirname(dir)) {
            const found = join(dir, "node_modules", "@arcforge", "cognet")
            if (existsSync(join(found, "package.json"))) return realpathSync(found)
            if (dirname(dir) === dir) throw err("COGNET_RUNTIME_UNAVAILABLE", { detail: `@arcforge/cognet is not installed for ${opts.root}` })
        }
    }

    return {
        /** The file it exports as `name` (`proto/cognet.proto`, `interfaces/chat@1`) — null when it exports none. */
        find(name: string): string | null {
            const root = installed()
            const { exports } = JSON.parse(readFileSync(join(root, "package.json"), "utf-8")) as { exports?: Record<string, string> }
            for (const [pattern, target] of Object.entries(exports ?? {})) {
                const [before, after] = pattern.split("*") as [string, string?]
                const wanted = `./${name}`
                if (after === undefined ? wanted !== pattern : !(wanted.startsWith(before) && wanted.endsWith(after))) continue
                const file = join(root, after === undefined ? target : target.replace("*", wanted.slice(before.length, wanted.length - after.length)))
                if (existsSync(file)) return file
            }
            return null
        },

        /** The same, of a file every runtime this platform works with has. */
        file(name: string): string {
            const found = this.find(name)
            if (!found) throw err("COGNET_RUNTIME_UNAVAILABLE", { detail: `${installed()} does not export ${name} — it is older than this platform` })
            return found
        },
    }
}
