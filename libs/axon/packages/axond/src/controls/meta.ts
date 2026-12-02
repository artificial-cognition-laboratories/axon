import ts from "typescript"
import { isValidCron } from "../schedule/cron"
import { vital, VITAL_NAMES, type VitalName } from "../vitals/index"
import { shape, type Shape } from "./shape"

/**
 * What a control file declares about itself, read WITHOUT running it.
 *
 * A control is one `.vue` file: its template is the prompt, rendered just
 * before a run, and its `defineControl({...})` is the set point the daemon
 * reconciles to. The scan reads every file on every pass, so it must never
 * execute one — a broken prompt would take the whole folder's listing down
 * with it, and a scan would run whatever the script does at import. The
 * object is parsed as syntax and only literals are accepted.
 */
export type ControlRuntime = "claude" | "axon"

export type ControlMeta = {
    /** Shown in plans and status. Defaults to the file's path. */
    name: string
    /** Five-field cron, local time. */
    cron: string
    /** False turns the control off: its schedule is paused, its history kept. */
    enabled: boolean
    /** Which binary the rendered prompt is handed to. */
    runtime: ControlRuntime
    description: string | null
    /** Minutes a run may take before it's stopped and recorded as failed. */
    timeout: number
    /** The claude runtime gets Claude in Chrome: the person's logged-in browser. Off unless a control asks. */
    chrome: boolean
    /** What each run leaves for the next and for today.md; checked on every write. */
    state: Shape
    /** The standard measurements each run writes (`axon vital`), drawn by every view. */
    vitals: VitalName[]
}

export type MetaRead = { ok: true; meta: ControlMeta } | { ok: false; reason: string }

/** The call a control declares itself with. One name, used by the scan, the render and the types. */
export const MACRO = "defineControl"

const RUNTIMES: readonly ControlRuntime[] = ["claude", "axon"]
export const KEYS = ["name", "cron", "enabled", "runtime", "description", "timeout", "chrome", "state", "vitals"] as const
/** Six hours: the longest an owner bot was ever given (TimeoutStartSec=6h). */
const DEFAULT_TIMEOUT = 360

export const meta = {
    /** The declared metadata of one control's source, or why it can't be read. */
    read(source: string, fallbackName: string): MetaRead {
        const script = scriptOf(source)
        if (script === null) return { ok: false, reason: "no <script setup> block" }
        const call = callIn(script)
        if (call === null) return { ok: false, reason: `no ${MACRO}({...}) call in <script setup>` }
        const literal = literalOf(call)
        if (typeof literal === "string") return { ok: false, reason: literal }
        return check(literal, fallbackName)
    },
}

/**
 * The fields, checked into a strict shape. An unknown key is refused rather
 * than ignored: `enable: false` typed for `enabled` must not leave a loop
 * running that its author believes is off.
 */
function check(value: Record<string, unknown>, fallbackName: string): MetaRead {
    for (const key of Object.keys(value)) {
        if (!(KEYS as readonly string[]).includes(key)) return { ok: false, reason: `unknown key "${key}" (known: ${KEYS.join(", ")})` }
    }
    const cron = value.cron
    if (typeof cron !== "string") return { ok: false, reason: "cron is required, a five-field string" }
    // Valid field ranges but never matching (day 31 of February) still passes
    // here; what's refused is a shape that cannot be a schedule at all.
    if (!isValidCron(cron)) return { ok: false, reason: `cron "${cron}" isn't five-field cron (minute 0-59, hour 0-23, day 1-31, month 1-12, weekday 0-7)` }
    const enabled = value.enabled ?? true
    if (typeof enabled !== "boolean") return { ok: false, reason: "enabled must be true or false" }
    const runtime = value.runtime ?? "axon"
    if (typeof runtime !== "string" || !(RUNTIMES as readonly string[]).includes(runtime)) {
        return { ok: false, reason: `runtime must be one of ${RUNTIMES.join(", ")}` }
    }
    const name = value.name ?? fallbackName
    if (typeof name !== "string" || name.trim() === "") return { ok: false, reason: "name must be a non-empty string" }
    const description = value.description ?? null
    if (description !== null && typeof description !== "string") return { ok: false, reason: "description must be a string" }
    const timeout = value.timeout ?? DEFAULT_TIMEOUT
    if (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout <= 0) return { ok: false, reason: "timeout must be a positive number of minutes" }
    const chrome = value.chrome ?? false
    if (typeof chrome !== "boolean") return { ok: false, reason: "chrome must be true or false" }
    if (chrome && runtime !== "claude") return { ok: false, reason: "chrome needs runtime \"claude\"" }
    const state = shape.read(value.state)
    if (!state.ok) return state
    const vitals = value.vitals ?? []
    if (!Array.isArray(vitals) || !vitals.every(name => typeof name === "string" && vital.isName(name))) {
        return { ok: false, reason: `vitals must be a list of ${VITAL_NAMES.map(name => `"${name}"`).join(", ")}` }
    }
    return {
        ok: true,
        meta: { name: name.trim(), cron: cron.trim(), enabled: enabled, runtime: runtime as ControlRuntime, description: description, timeout: timeout, chrome: chrome, state: state.value, vitals: vitals as VitalName[] },
    }
}

/** The body of the `<script setup>` block, or null without one. */
function scriptOf(source: string): string | null {
    const match = /<script\b[^>]*\bsetup\b[^>]*>([\s\S]*?)<\/script>/i.exec(source)
    return match ? match[1]! : null
}

/** The first top-level `defineControl(...)` call's argument. */
function callIn(script: string): ts.Expression | null {
    const file = ts.createSourceFile("control.ts", script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    for (const statement of file.statements) {
        if (!ts.isExpressionStatement(statement)) continue
        const expression = statement.expression
        if (!ts.isCallExpression(expression)) continue
        if (!ts.isIdentifier(expression.expression) || expression.expression.text !== MACRO) continue
        return expression.arguments[0] ?? null
    }
    return null
}

/** The object literal as a value, or a reason it isn't one of literals. */
function literalOf(node: ts.Expression): Record<string, unknown> | string {
    if (!ts.isObjectLiteralExpression(node)) return `${MACRO} takes an object literal`
    const out: Record<string, unknown> = {}
    for (const property of node.properties) {
        if (!ts.isPropertyAssignment(property)) return `${MACRO} accepts plain key: value pairs only`
        const key = ts.isIdentifier(property.name) || ts.isStringLiteral(property.name) ? property.name.text : null
        if (key === null) return `${MACRO} keys must be plain names`
        // The last of two would win silently, and the first is the one a reader sees.
        if (key in out) return `"${key}" is given twice`
        const value = ts.isObjectLiteralExpression(property.initializer) ? literalOf(property.initializer)
            : ts.isArrayLiteralExpression(property.initializer) ? listOf(property.initializer)
            : valueOf(property.initializer)
        if (typeof value === "string" && ts.isObjectLiteralExpression(property.initializer)) return value
        if (value === undefined) return `"${key}" must be a literal (a string, number, boolean or object of them)`
        out[key] = value
    }
    return out
}

/** An array of literals, or undefined when anything in it isn't one. */
function listOf(node: ts.ArrayLiteralExpression): unknown[] | undefined {
    const out = node.elements.map(element => valueOf(element))
    return out.every(item => item !== undefined) ? out : undefined
}

function valueOf(node: ts.Expression): unknown {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
    if (ts.isNumericLiteral(node)) return Number(node.text)
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false
    if (node.kind === ts.SyntaxKind.NullKeyword) return null
    return undefined
}
