/**
 * A control's state: the few named values each run leaves for the next, and
 * for whatever shows the workspace (today.md). Declared in `defineControl`
 * as `state: { errors: "number" }`, so the daemon knows the shape before any
 * run, and every write is checked against it at the seam: the CLI.
 *
 * Flat on purpose. A state is a readout, the numbers on a dashboard box, not
 * a store; anything deeper belongs in a file the control writes itself.
 */
export type FieldType = "number" | "string" | "boolean" | "string[]" | "number[]"
export type Shape = Record<string, FieldType>
export type Value = number | string | boolean | string[] | number[]
export type State = Record<string, Value>

export const FIELD_TYPES: readonly FieldType[] = ["number", "string", "boolean", "string[]", "number[]"]

/** What a run says of its set point, as `axon control report <status>`. */
export const STATUSES = ["holds", "drifted", "needs-person"] as const
export type Status = (typeof STATUSES)[number]

type Read<T> = { ok: true; value: T } | { ok: false; reason: string }

export const shape = {
    /** A declared `state: {...}`, checked; a missing one is an empty shape. */
    read(value: unknown): Read<Shape> {
        if (value === undefined) return { ok: true, value: {} }
        if (typeof value !== "object" || value === null || Array.isArray(value)) return { ok: false, reason: `state must be an object of field: type (types: ${FIELD_TYPES.join(", ")})` }
        const out: Shape = {}
        for (const [key, type] of Object.entries(value)) {
            if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key)) return { ok: false, reason: `state field "${key}" must be a plain name` }
            if (typeof type !== "string" || !(FIELD_TYPES as readonly string[]).includes(type)) return { ok: false, reason: `state.${key} must be one of ${FIELD_TYPES.map(t => `"${t}"`).join(", ")}` }
            out[key] = type as FieldType
        }
        return { ok: true, value: out }
    },

    /**
     * `key=value` pairs, as an agent types them, into checked values.
     *
     * Lists take commas (`files=a.ts,b.ts`, `files=` is empty) or JSON
     * (`files=["a,b.ts"]`). Every refusal names the field, what it expected and
     * what it got, so the agent can fix the call without reading anything else.
     */
    parse(declared: Shape, pairs: string[]): Read<State> {
        if (pairs.length === 0) return { ok: false, reason: "nothing to set: give field=value pairs" }
        const out: State = {}
        for (const pair of pairs) {
            const at = pair.indexOf("=")
            if (at <= 0) return { ok: false, reason: `"${pair}" isn't field=value` }
            const key = pair.slice(0, at)
            const type = declared[key]
            if (!type) return { ok: false, reason: `"${key}" isn't in this control's state (${describe(declared)})` }
            const value = valueOf(type, pair.slice(at + 1))
            if (value === undefined) return { ok: false, reason: `${key}: expected ${type}, got ${JSON.stringify(pair.slice(at + 1))}` }
            out[key] = value
        }
        return { ok: true, value: out }
    },

    /** The fields a report needs that the state doesn't have yet. */
    missing(declared: Shape, state: State): string[] {
        return Object.keys(declared).filter(key => !(key in state))
    },

    describe: describe,
}

/** `errors: number, files: string[]`, or "none declared". */
function describe(declared: Shape): string {
    const fields = Object.entries(declared).map(([key, type]) => `${key}: ${type}`)
    return fields.length ? fields.join(", ") : "none declared"
}

function valueOf(type: FieldType, raw: string): Value | undefined {
    switch (type) {
        case "string": return raw
        case "number": return numberOf(raw)
        case "boolean": return raw === "true" ? true : raw === "false" ? false : undefined
        case "string[]": {
            const list = listOf(raw)
            return list?.every(item => typeof item === "string") ? list as string[] : undefined
        }
        case "number[]": {
            const list = listOf(raw)?.map(item => typeof item === "number" ? item : typeof item === "string" ? numberOf(item) : undefined)
            return list?.every(item => item !== undefined) ? list as number[] : undefined
        }
    }
}

function numberOf(raw: string): number | undefined {
    const value = Number(raw)
    return raw.trim() !== "" && Number.isFinite(value) ? value : undefined
}

function listOf(raw: string): unknown[] | undefined {
    if (raw.trim() === "") return []
    if (!raw.trim().startsWith("[")) return raw.split(",").map(item => item.trim())
    try {
        const value: unknown = JSON.parse(raw)
        return Array.isArray(value) ? value : undefined
    } catch {
        return undefined
    }
}
