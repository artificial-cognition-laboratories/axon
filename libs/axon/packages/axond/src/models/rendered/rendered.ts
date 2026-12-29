import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { err } from "@arcforge/err"
import type { LoadedWeight, ModelAdapter } from "../adapter"

export type RenderedOpts = {
    /** The adapter whose transforms are kept. */
    adapter: ModelAdapter
    /** Where renditions are kept, one file each. */
    dir: string
    /** The runtime that renders, by name and version: a new version may render differently, so it is part of the key. */
    renderer(): string
}

/**
 * Rendered — a synthesis made once is kept on disk and answered from there.
 *
 * Speech from the same weight, runtime and input is the same speech, so
 * saying a fixed phrase again (an agent's library of openings, at every boot)
 * costs a file read instead of seconds of CPU the agent needs for hearing.
 * The key is everything the output depends on: the weight's own directory
 * (which names its revision), the renderer's version, and the whole input.
 * A rendition is written whole and then renamed into place, so a crash
 * never leaves half of one to be read back.
 */
export function Rendered(opts: RenderedOpts): ModelAdapter {
    return {
        runtime: opts.adapter.runtime,
        claims: path => opts.adapter.claims(path),

        async load(path: string): Promise<LoadedWeight> {
            const loaded = await opts.adapter.load(path)
            const made = loaded.transform
            if (!made) return loaded
            const kept = Kept({ dir: opts.dir, path: path, renderer: opts.renderer() })
            const transform = async (input: unknown): Promise<unknown> => {
                const found = kept.read(input)
                if (found !== undefined) return found
                const output = await made(input)
                kept.write(input, output)
                return output
            }
            return { ...loaded, transform: transform, run: transform }
        },
    }
}

/** The renditions of one weight, by input. */
function Kept(opts: { dir: string; path: string; renderer: string }) {
    const file = (input: unknown) => join(opts.dir, `${createHash("sha256").update(JSON.stringify([opts.path, opts.renderer, input])).digest("hex")}.json`)
    return {
        read(input: unknown): unknown {
            const at = file(input)
            if (!existsSync(at)) return undefined
            try {
                return JSON.parse(readFileSync(at, "utf-8"))
            } catch (cause) {
                throw err("MODEL_RUN_FAILED", { detail: `the kept rendition ${at} cannot be read — delete it to render again`, context: { path: opts.path }, cause: cause })
            }
        },
        write(input: unknown, output: unknown): void {
            mkdirSync(opts.dir, { recursive: true })
            const at = file(input)
            writeFileSync(`${at}.part`, JSON.stringify(output))
            renameSync(`${at}.part`, at)
        },
    }
}
