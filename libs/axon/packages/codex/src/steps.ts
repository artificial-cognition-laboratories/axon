import { resolve } from "node:path"
import type { ActivityPayloads, ActivityType, ConverseStep } from "@arcforge/types"

/** As much of one side of an edit as is passed on: enough to read, not enough to weigh the record down. */
const SIDE = 16_000

type Input = Readonly<Record<string, unknown>>
type Described = { [T in ActivityType]: { activity: T; data: Partial<ActivityPayloads[T]> } }[ActivityType]

/** One file a patch changes, as Codex reports it. */
export type CodexChange = { path: string; kind: { type: "add" } | { type: "delete" } | { type: "update"; move_path: string | null }; diff: string }

const text = (value: unknown): string => typeof value === "string" ? value : ""
const cut = (value: string): string => value.length <= SIDE ? value : `${value.slice(0, SIDE)}\n…`

/** The id of the step that changes one file, within the patch that changes several. */
export const patched = (id: string, path: string): string => `${id}:${path}`

/**
 * A tool Codex means to use, as the steps a policy judges: by the names the
 * same things go by whichever model does them.
 */
export function asked(id: string, tool: string, input: Input, cwd: string): ConverseStep[] {
    if (tool === "apply_patch") {
        const files = [...text(input.command).matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)].map(match => resolve(cwd, match[1]!.trim()))
        // One that names nothing we can read is judged as itself, and not let by for being strange.
        if (files.length > 0) return [...new Set(files)].map(path => ({ id: patched(id, path), tool: "Edit", input: { file_path: path } }))
    }
    if (tool === "webrun") {
        const list = (value: unknown): Input[] => Array.isArray(value) ? value as Input[] : []
        const pages = list(input.open).map(one => text(one.ref_id)).filter(ref => /^https?:/.test(ref))
        if (pages.length > 0) return pages.map((url, at) => ({ id: `${id}:${at}`, tool: "WebFetch", input: { url: url } }))
        return [{ id: id, tool: "WebSearch", input: { query: list(input.search_query).map(one => text(one.q)).join(", ") } }]
    }
    if (tool === "view_image") return [{ id: id, tool: "Read", input: { file_path: resolve(cwd, text(input.path)) } }]
    return [{ id: id, tool: tool, input: input }]
}

/** What a step does, in the words an agent's work is recorded in. */
export function described(tool: string, input: Input): Described {
    switch (tool) {
        case "Bash": return { activity: "proc:exec", data: { command: text(input.command) } }
        case "Edit": return { activity: "file:patch", data: { path: text(input.file_path) } }
        case "Read": return { activity: "file:read", data: { path: text(input.file_path) } }
        case "WebFetch": return { activity: "http", data: { method: "GET", url: text(input.url) } }
        case "WebSearch": return { activity: "note", data: { text: `Searched the web for “${text(input.query).slice(0, 200)}”` } }
    }
    const [, server, name] = tool.match(/^mcp__(.+?)__(.+)$/) ?? []
    return { activity: "note", data: { text: server ? `Used ${name!.replaceAll("_", " ")} from ${server}` : `Used ${tool.replaceAll("_", " ")}` } }
}

/** What a patch did to one file. */
export function changed({ path, kind, diff }: CodexChange): Described {
    if (kind.type === "add") return { activity: "file:write", data: { path: path, bytes: Buffer.byteLength(diff) } }
    if (kind.type === "delete") return { activity: "file:delete", data: { path: path } }
    const lines = diff.split("\n").filter(line => !/^(@@|---|\+\+\+)/.test(line))
    const side = (other: string): string => cut(lines.filter(line => !line.startsWith(other)).map(line => line.slice(1)).join("\n"))
    return { activity: "file:patch", data: { path: kind.move_path ?? path, before: side("+"), after: side("-") } }
}
