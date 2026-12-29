import type { ActivityPayloads, ActivityType } from "@arcforge/types"

/** As much of one side of an edit as is passed on: enough to read, not enough to weigh the record down. */
const SIDE = 16_000

type Input = Readonly<Record<string, unknown>>
type Described = { [T in ActivityType]: { activity: T; data: Partial<ActivityPayloads[T]> } }[ActivityType]

const text = (value: unknown): string => typeof value === "string" ? value : ""
const cut = (value: unknown): string => text(value).length <= SIDE ? text(value) : `${text(value).slice(0, SIDE)}\n…`
const first = (value: unknown): string => text(value).split("\n")[0]!.slice(0, 200)
const search = (input: Input): Described => ({ activity: "file:search", data: { query: text(input.pattern), ...(typeof input.path === "string" ? { scope: input.path } : {}) } })
const helper = (input: Input): Described => ({ activity: "note", data: { text: `Set a helper to work: ${first(input.description) || first(input.prompt)}` } })

/** Claude's own tools, as the work they do. Null: its own bookkeeping, which nobody watching needs to see. */
const TOOLS: Readonly<Record<string, ((input: Input) => Described) | null>> = {
    Read: input => {
        const from = typeof input.offset === "number" ? input.offset : null
        const range: [number, number] | null = typeof input.limit === "number" ? [from ?? 1, (from ?? 1) + input.limit - 1] : from !== null ? [from, -1] : null
        return { activity: "file:read", data: { path: text(input.file_path), ...(range ? { range: range } : {}) } }
    },
    Write: input => ({ activity: "file:write", data: { path: text(input.file_path), bytes: Buffer.byteLength(text(input.content)) } }),
    Edit: input => ({ activity: "file:patch", data: { path: text(input.file_path), before: cut(input.old_string), after: cut(input.new_string) } }),
    NotebookEdit: input => ({ activity: "file:patch", data: { path: text(input.notebook_path), before: "", after: cut(input.new_source) } }),
    Glob: search,
    Grep: search,
    Bash: input => ({ activity: "proc:exec", data: { command: text(input.command) } }),
    WebFetch: input => ({ activity: "http", data: { method: "GET", url: text(input.url) } }),
    WebSearch: input => ({ activity: "note", data: { text: `Searched the web for “${first(input.query)}”` } }),
    Skill: input => ({ activity: "note", data: { text: `Used the ${text(input.skill)} skill` } }),
    Agent: helper,
    Task: helper,
    TodoWrite: null,
    TaskCreate: null,
    TaskGet: null,
    TaskList: null,
    TaskUpdate: null,
    TaskOutput: null,
    TaskStop: null,
    ToolSearch: null,
}

/** What a step does, in the words an agent's work is recorded in. */
export function described(tool: string, input: Input): Described | null {
    const known = TOOLS[tool]
    if (known !== undefined) return known?.(input) ?? null
    // From a server the person added: `mcp__linear__create_issue`.
    const [, server, name] = tool.match(/^mcp__(.+?)__(.+)$/) ?? []
    return { activity: "note", data: { text: server ? `Used ${name!.replaceAll("_", " ")} from ${server}` : `Used ${tool}` } }
}
