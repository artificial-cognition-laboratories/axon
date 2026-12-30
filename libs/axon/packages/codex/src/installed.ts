import { homedir } from "node:os"
import { join } from "node:path"
import { Program } from "./program"

/** What a program started from inside a Codex session inherits from it, and would take itself for a part of. */
const INHERITED = /^(CODEX_THREAD_ID|CODEX_CI|CODEX_SANDBOX.*)$/

/** The agent platform's own secrets, which are none of a model's business. */
const OURS = /^AXON_/

/** Where its installers put it, for a daemon that has none of a shell's PATH. */
const PLACES = [join(homedir(), ".local", "bin"), join(homedir(), ".bun", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]

/** A model as the program lists it — the part of it read here. */
export type CodexModel = {
    model: string
    displayName: string
    hidden: boolean
    supportedReasoningEfforts: ReadonlyArray<{ reasoningEffort: string }>
    inputModalities: readonly string[]
}

/** A hook as the program reports it: what it would run, and whether it is going to. */
export type CodexHook = { key: string; command?: string; currentHash: string; enabled: boolean; trustStatus: string }

/** Installed — the `codex` on this machine: where it is, and what it says of itself. */
export function Installed(opts: { env?: Readonly<Record<string, string | undefined>> } = {}) {
    const given = opts.env ?? process.env
    const env: Record<string, string | undefined> = {
        ...Object.fromEntries(Object.entries(given).filter(([name]) => !INHERITED.test(name) && !OURS.test(name))),
        PATH: [given.PATH, ...PLACES].filter(Boolean).join(":"),
    }

    /** Ask it one thing, of a process started for it. Nothing is said to a model, so it costs nothing. */
    async function ask<T>(args: readonly string[], method: string, params: object): Promise<T> {
        const program = await start(args, { note: () => {}, request: async () => { throw new Error("nothing was begun that could ask") }, gone: () => {} })
        try {
            return await program.call<T>(method, params)
        } finally {
            await program.close()
        }
    }

    function start(args: readonly string[], on: Parameters<typeof Program>[0]["on"], extra: Readonly<Record<string, string>> = {}) {
        const found = Bun.which("codex", { PATH: env.PATH! })
        if (!found) throw new Error("Codex is not installed on this machine: there is no `codex` to run")
        return Program({ command: [found, ...args, "app-server"], env: { ...env, ...extra }, on: on })
    }

    return {
        start: start,

        /** The models the person's own plan offers. */
        async models(): Promise<CodexModel[]> {
            const { data } = await ask<{ data: CodexModel[] }>([], "model/list", {})
            return data.filter(model => !model.hidden)
        },

        /** The hooks it would run in `cwd`, started with these arguments. */
        async hooks(args: readonly string[], cwd: string): Promise<CodexHook[]> {
            const { data } = await ask<{ data: Array<{ hooks: CodexHook[] }> }>(args, "hooks/list", { cwds: [cwd] })
            return data.flatMap(one => one.hooks)
        },
    }
}

export type InstalledT = ReturnType<typeof Installed>
