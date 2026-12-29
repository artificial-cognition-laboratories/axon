import type { ActivityRow } from "./fold"

/** An activity in words: what was done, to what, and how it came out. */
export type Description = {
    /** Null for an activity that is its own sentence, or one newer than this reader. */
    verb: string | null
    subject: string
    /** Match counts, sizes, exit codes — whatever the settled activity is worth saying about. */
    outcome: string | null
}

/**
 * Put one activity into words.
 *
 * `path` renders a filesystem path for the surface doing the reading: the
 * record holds absolute ones, and only the reader knows where it stands.
 */
export function describe(row: ActivityRow, opts: { path: (path: string) => string; now: number }): Description {
    const verbs = VERBS[row.activity]
    return {
        verb: verbs ? verbs[row.phase === "declared" ? 0 : 1] : null,
        subject: words.subject(row, value => typeof value === "string" ? opts.path(value) : String(value ?? "")),
        outcome: words.outcome(row, opts.now),
    }
}

/** Why policy refused a call, in words; a spelling newer than this reader passes through verbatim. */
export function denialReason(rule: string): string {
    return REASONS[rule] ?? rule
}

/** [in-flight, settled] verb pair per vocabulary type. */
const VERBS: Record<string, [pending: string, done: string]> = {
    "file:read": ["reading", "read"],
    "file:write": ["writing", "wrote"],
    "file:patch": ["patching", "patched"],
    "file:delete": ["deleting", "deleted"],
    "file:move": ["moving", "moved"],
    "file:search": ["searching", "searched"],
    "file:list": ["listing", "listed"],
    "vcs:status": ["checking", "checked"],
    "vcs:diff": ["diffing", "diffed"],
    "vcs:log": ["reading", "read"],
    "vcs:show": ["reading", "read"],
    "process:chdir": ["changing directory to", "changed directory to"],
    "proc:spawn": ["spawning", "spawned"],
    "proc:kill": ["stopping", "stopped"],
    "proc:exec": ["running", "ran"],
    "http": ["fetching", "fetched"],
    "speech": ["speaking", "spoke"],
}

const words = {
    subject(row: ActivityRow, show: (value: unknown) => string): string {
        const d = row.data
        switch (row.activity) {
            case "file:read": {
                const range = d.range as [number, number] | undefined
                return `${show(d.path)}${range ? ` :${range[0]}–${range[1] === -1 ? "" : range[1]}` : ""}`
            }
            case "file:write":
            case "file:patch":
            case "file:delete":
            case "file:list":
                return show(d.path)
            case "file:move":
                return `${show(d.from)} → ${show(d.to)}`
            case "file:search":
                return `"${d.query}"${d.scope ? ` in ${show(d.scope)}` : ""}`
            case "vcs:status":
                return "git status"
            case "vcs:diff":
                return `git diff${d.args ? ` ${d.args}` : ""}`
            case "vcs:log":
                return `git log${d.args ? ` ${d.args}` : ""}`
            case "vcs:show":
                return `git show${d.args ? ` ${d.args}` : ""}`
            case "process:chdir":
                return show(d.cwd)
            case "proc:spawn":
            case "proc:exec":
                return String(d.command ?? "")
            case "proc:kill":
                return d.command ? String(d.command) : `process ${d.procId ?? ""}`
            case "http":
                return `${d.method ?? "GET"} ${d.url ?? ""}`
            case "speech":
                return `"${d.text}"`
            case "note":
                return String(d.text ?? "")
            default:
                // Unknown vocabulary (a runtime newer than this reader) — a
                // generic key-value render, never dropped.
                return `${row.activity} ${Object.entries(d).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(" ")}`
        }
    },

    outcome(row: ActivityRow, now: number): string | null {
        const d = row.data
        const command = row.activity === "proc:exec" || row.activity === "proc:spawn"
        const output = typeof d.outputBytes === "number" && d.outputBytes > 0 ? `${words.bytes(d.outputBytes)} output` : null
        if (row.phase === "declared" && command) {
            const elapsed = typeof d.startedAt === "number" ? words.elapsed(now - d.startedAt) : null
            return [elapsed, output].filter(Boolean).join(" · ") || null
        }
        if (row.phase !== "done") return null
        if (command) {
            const ended = d.stopped === true ? "stopped" : typeof d.exitCode === "number" && d.exitCode !== 0 ? `exit ${d.exitCode}` : null
            return [ended, output].filter(Boolean).join(" · ") || null
        }
        if (row.activity === "file:search") return typeof d.matches === "number" ? `${d.matches} ${d.matches === 1 ? "match" : "matches"}` : null
        if (row.activity === "file:write") return typeof d.bytes === "number" ? words.bytes(d.bytes) : null
        if (row.activity === "http") return typeof d.status === "number" ? String(d.status) : null
        return null
    },

    bytes(bytes: number): string {
        if (bytes < 1024) return `${bytes}b`
        if (bytes < 1024 * 1024) return `${Math.round(bytes / 102.4) / 10}kb`
        return `${Math.round(bytes / 104_857.6) / 10}mb`
    },

    elapsed(ms: number): string | null {
        const seconds = Math.floor(ms / 1000)
        if (seconds < 1) return null
        if (seconds < 60) return `${seconds}s`
        return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
    },
}

/**
 * Rule spellings, as something a person can act on.
 *
 * The deciders emit a vocabulary ("no-policy", "not-allowed", …) whose members
 * imply DIFFERENT fixes — add a rule, remove one, answer a prompt. Collapsing
 * them to "denied" throws away the only part that tells a reader what to do.
 * Unknown spellings pass through verbatim: the vocabulary is additive, and a
 * log written by a newer runtime must still render something true here rather
 * than being flattened into a wrong guess.
 */
const REASONS: Record<string, string> = {
    // decideShell's vocabulary (policy-shell.ts).
    "no-policy": "no rule permits it",
    "not-allowed": "not in the allow list",
    "denied": "explicitly denied",
    "args": "those arguments are not permitted",
    "raw-shell": "raw shell is off",
    // Escalation outcomes — a person was asked, and this is what happened.
    "escalation-denied": "you declined it",
    "escalation-timeout": "the prompt went unanswered",
    // Nobody was there to ask — a script, CI, an agent shelling out. Names the
    // grant, because unlike a refusal this one has a fix.
    "escalation-headless": "needs approval, and nothing was listening",
    // A TOOL rule is a policy VALUE stringified, not a vocabulary word: a
    // tool denied by `policy: { tools: { greeter: false } }` records
    // rule "false", and `undefined` is the default-deny of a tool with no
    // rule at all. Rendering those verbatim would put the word "false" in
    // front of a user as though it explained something.
    "false": "turned off in policy",
    "undefined": "no rule permits it",
}
