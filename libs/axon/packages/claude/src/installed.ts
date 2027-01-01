import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { query, type ModelInfo } from "@anthropic-ai/claude-agent-sdk"

/**
 * What a program started from inside a Claude session inherits from it. A
 * `claude` that finds these believes it is that session's child — it reports
 * to it, and takes its id — so ours is started without them.
 */
const INHERITED = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_.*|AI_AGENT)$/

/** The agent platform's own secrets, which are none of a model's business. */
const OURS = /^AXON_/

/** Long enough for a slow disk, short enough that a boot is not held by a program that hangs. */
const ASK_MS = 15_000

/** Where its installers put it. A daemon started with the machine has none of a shell's PATH, so these are looked in after it. */
const PLACES = [join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]

type InstalledOpts = {
    env?: Readonly<Record<string, string | undefined>>
}

/**
 * Installed — the `claude` on this machine: where it is, and what it says of
 * itself. Found by name on the PATH, so whatever the person put in front of it
 * (a switcher between accounts, say) is what runs.
 */
export function Installed(opts: InstalledOpts = {}) {
    const given = opts.env ?? process.env
    const env: Record<string, string | undefined> = {
        ...Object.fromEntries(Object.entries(given).filter(([name]) => !INHERITED.test(name) && !OURS.test(name))),
        PATH: [given.PATH, ...PLACES].filter(Boolean).join(":"),
    }

    return {
        /** The environment it is started in. */
        env: env,

        /** The program — thrown for when there is none, in words the person can act on. */
        required(): string {
            const found = Bun.which("claude", { PATH: env.PATH! })
            if (!found) throw new Error("Claude is not installed on this machine: there is no `claude` to run")
            return found
        },

        /**
         * The models the person's own plan offers, as the program lists them.
         * Starts it and asks; says nothing to a model, so it costs nothing.
         */
        async models(): Promise<ModelInfo[]> {
            const asking = query({
                // Never yields: a session opened to be asked about itself.
                prompt: (async function* () { await new Promise(() => {}) })(),
                options: {
                    pathToClaudeCodeExecutable: this.required(),
                    env: env,
                    // Not the daemon's own folder: that's wherever it was first started from, which may be gone by now.
                    cwd: tmpdir(),
                    settingSources: [],
                    tools: [],
                    persistSession: false,
                },
            })
            let timer: ReturnType<typeof setTimeout> | undefined
            try {
                const slow = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Claude did not answer within ${ASK_MS / 1000} seconds of being started`)), ASK_MS) })
                return (await Promise.race([asking.initializationResult(), slow])).models
            } finally {
                clearTimeout(timer)
                asking.close()
            }
        },
    }
}

export type InstalledT = ReturnType<typeof Installed>
