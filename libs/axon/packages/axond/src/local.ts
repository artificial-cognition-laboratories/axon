import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

/**
 * A workspace's `.axon/`: what axon keeps for a checkout that a person
 * doesn't write. Job logs, control state, generated types. Ignored by git
 * as a whole, so nothing in it needs its own rule.
 */
export const LOCAL_DIR = ".axon"

/** The path of `parts` inside the workspace's `.axon/`, made ready to write. */
export function local(workspace: string, ...parts: string[]): string {
    const root = join(workspace, LOCAL_DIR)
    mkdirSync(root, { recursive: true })
    const ignore = join(root, ".gitignore")
    if (!existsSync(ignore)) writeFileSync(ignore, "*\n")
    const path = join(root, ...parts)
    mkdirSync(dirname(path), { recursive: true })
    return path
}

/**
 * Carry a folder from where an older axon kept it, once: only when the new
 * place is empty, so it never merges two histories or overwrites one.
 */
export function carried(from: string, to: string): string {
    if (existsSync(from) && !existsSync(to)) renameSync(from, to)
    return to
}
