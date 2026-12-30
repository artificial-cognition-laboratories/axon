import { statSync } from "node:fs"
import { join } from "node:path"
import { err } from "@arcforge/err"
import type { OpenWorld, WorldInfo } from "../types"
import type { TerraT } from "./terra"

/** What terra says there is. `open` is null from a terra too old to say what's running. */
type Read = { worlds: WorldInfo[]; open: OpenWorld[] | null }

/**
 * Servers — the worlds this lab can run: the player's own, as the game's Play list shows them, and
 * the ones open on this machine already. terra says which (`terra worlds --json`): the home, the
 * profile signed in to the game, its worlds and what's running are terra's to know, so a second
 * reader of them here would be a second answer.
 */
export function Servers(opts: { terra: TerraT }) {
    async function read(): Promise<Read> {
        const proc = Bun.spawn([opts.terra.path(), "worlds", "--json"], { windowsHide: true, stdout: "pipe", stderr: "pipe" })
        const [code, out, problem] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
        if (code !== 0) throw err("WORLD_REFUSED", { detail: `terra worlds: ${problem.trim() || `exited ${code}`}` })
        return parsed(out)
    }

    return { read: read }
}

export type ServersT = ReturnType<typeof Servers>

/** `terra worlds --json`, read strictly: a line that isn't it is terra and the lab disagreeing. */
function parsed(text: string): Read {
    const said = fields(json(text))
    if (!Array.isArray(said.worlds)) throw err("WORLD_REFUSED", { detail: `terra worlds said no worlds: ${text.slice(0, 200)}` })
    if (said.running !== undefined && !Array.isArray(said.running)) throw err("WORLD_REFUSED", { detail: `terra worlds said what's running, but not as a list: ${text.slice(0, 200)}` })
    return { worlds: said.worlds.map(saved), open: said.running?.map(opened) ?? null }
}

function json(text: string): unknown {
    try {
        return JSON.parse(text.trim().split("\n").at(-1) ?? "")
    } catch {
        throw err("WORLD_REFUSED", { detail: `terra worlds said something that isn't JSON: ${text.slice(0, 200)}` })
    }
}

function saved(value: unknown): WorldInfo {
    const { name, path, title } = fields(value)
    if (typeof name !== "string" || typeof path !== "string") throw err("WORLD_REFUSED", { detail: `terra worlds listed a world without a name or path: ${JSON.stringify(value)}` })
    return {
        name: name,
        ...(typeof title === "string" ? { title: title } : {}),
        path: path,
        modifiedAt: statSync(join(path, "world.mt")).mtime.toISOString(),
        source: "lab" as const,
    }
}

function opened(value: unknown): OpenWorld {
    const { ref, title, path, by } = fields(value)
    if (typeof ref !== "string" || typeof title !== "string" || typeof path !== "string") throw err("WORLD_REFUSED", { detail: `terra worlds listed a running world without its address, title or path: ${JSON.stringify(value)}` })
    return { address: ref, title: title, path: path, by: by === "game" ? "game" : "tools" }
}

const fields = (value: unknown): Record<string, unknown> => typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value)) : {}
