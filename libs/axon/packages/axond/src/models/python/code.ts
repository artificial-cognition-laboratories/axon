import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { err } from "@arcforge/err"

/** The Python a model brings with it, and whether a person has said it may run. */
export type ModelCode = { files: string[]; allowed: boolean }

/**
 * Code — the Python that some models bring, and which of it a person has let
 * run.
 *
 * It would run as this person, with everything they can reach, so it never
 * does unasked. What is allowed is the code itself, by what is in it: a model
 * whose code has since changed has not been allowed.
 */
export function Code(opts: { /** Where what was allowed is written down. */ path: string }) {
    function allowed(): string[] {
        if (!existsSync(opts.path)) return []
        try {
            const read: unknown = JSON.parse(readFileSync(opts.path, "utf-8"))
            if (Array.isArray(read) && read.every(entry => typeof entry === "string")) return read
        } catch (cause) {
            throw err("MODEL_LOAD_FAILED", { detail: `${opts.path}, which says whose code may run, cannot be read`, cause: cause })
        }
        throw err("MODEL_LOAD_FAILED", { detail: `${opts.path} should hold a list of names, and does not` })
    }

    function brought(model: string): { files: string[]; digest: string } | null {
        if (!asks(model)) return null
        const files = readdirSync(model, { recursive: true, encoding: "utf-8" }).filter(file => file.endsWith(".py")).sort()
        const digest = createHash("sha256")
        for (const file of files) digest.update(file).update("\0").update(readFileSync(join(model, file))).update("\0")
        return { files: files, digest: digest.digest("hex") }
    }

    return {
        /** The code the model in this directory would run, or null when it runs none of its own. */
        of(model: string): ModelCode | null {
            const found = brought(model)
            return found && { files: found.files, allowed: allowed().includes(found.digest) }
        },

        allow(model: string): void {
            const found = brought(model)
            const before = allowed()
            if (!found || before.includes(found.digest)) return
            mkdirSync(dirname(opts.path), { recursive: true })
            writeFileSync(`${opts.path}.part`, `${JSON.stringify([...before, found.digest], null, 2)}\n`)
            renameSync(`${opts.path}.part`, opts.path)
        },
    }
}

export type CodeT = ReturnType<typeof Code>

/** Whether any of its settings name a class of its own. Python that merely sits beside a model is never run. */
function asks(model: string): boolean {
    return readdirSync(model).filter(file => file.endsWith(".json")).some(file => readFileSync(join(model, file), "utf-8").includes("\"auto_map\""))
        // A pipeline names its own classes by the file they are in, in any of its directories.
        || existsSync(join(model, "model_index.json")) && readdirSync(model, { recursive: true, encoding: "utf-8" }).some(file => file.endsWith(".py"))
}
