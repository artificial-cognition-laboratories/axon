import type { AxonSessionEvent, AxonKernelEvent, AxonEntry } from "@arcforge/types"
import type { VerbosityProfile } from "@arcforge/types"

/**
 * Timeline visibility — which events the timeline view shows, driven by the
 * profile's VerbosityProfile (platform/services/store/types.ts). Entry content
 * (user/agent turns) is always visible; this layer governs the channels
 * around it.
 *
 * Session events carry three levels:
 *   error — something went wrong. Always shown, at every verbosity.
 *   info  — facts the user acts on or notices (hot reloads). Shown by default.
 *   debug — lifecycle plumbing (session started, booted). Machinery
 *           working correctly is not news — verbose only.
 *
 * New session event types default to "debug": plumbing until proven
 * interesting, so a new runtime event never spams the timeline by accident.
 */
export type Verbosity = NonNullable<VerbosityProfile["session"]>

export type EventLevel = "error" | "info" | "debug"

/** One resolved, no-undefined view of the profile — normalize once at the seam. */
export type ResolvedVerbosity = Required<VerbosityProfile>

export function resolveVerbosity(profile: VerbosityProfile | undefined): ResolvedVerbosity {
    return {
        session: profile?.session ?? "normal",
        kernel: profile?.kernel ?? false,
        cognet: profile?.cognet ?? false,
    }
}

const INFO_TYPES = new Set<string>([
    "axon:reload:start",
    "axon:reload:complete",
    "axon:install:start",
    "axon:install:complete",
    "axon:uninstall:start",
    "axon:uninstall:complete",
    // Same standing as install: a capability the agent has just changed
    // version underneath the user, which explains different behaviour.
    "axon:update:start",
    "axon:update:complete",
    "axon:model:complete", // the agent's engine moved — explains a different voice

    // A script the user ran. Info rather than debug for the same reason a
    // reload is: it explains why the agent suddenly started working, and a
    // turn with no visible cause reads as the agent acting on its own.
    // Every member, so the row can settle — a start with no end spins forever.
    "axon:script:start",
    "axon:script:log",
    "axon:script:complete",
    "axon:script:failed",
    "axon:script:interrupted",

    // The conversation was summed up to make room — explains a model that
    // remembers the gist of what came before, and not the details.
    "axon:compact:complete",

    // A scanner could not read something the user wrote — a tool that will not
    // compile, a module whose declarations failed, a prompt that would not
    // introspect. The agent is running WITHOUT that thing.
    //
    // This is the reason several scanners threw rather than warning: a warning
    // classified as debug is hidden at default verbosity, so degrading meant
    // failing silently and crashing was the only way to be heard. It is info
    // because a capability the user installed is missing — which they cannot
    // act on, or even notice, unless it is said.
    "build:warning",

    // A connect flow is the ONE session event family the user is actively
    // driving — the cards ARE the interface, not a record of something that
    // happened elsewhere. Hidden at default verbosity, `:connect` renders
    // nothing and the browser opens with no explanation, which is precisely
    // the failure this list's "default to debug" rule is meant to prevent for
    // everything else.
    "axon:connect:start",
    "axon:connect:step",
    "axon:connect:complete",
    "axon:connect:interrupted",
])

export function eventLevel(type: AxonSessionEvent["type"]): EventLevel {
    if (type.endsWith(":error") || type.endsWith(":failed")) return "error"
    if (INFO_TYPES.has(type)) return "info"
    return "debug"
}

/**
 * Is this `axon:error` a tool call's own failure, already shown on its row?
 *
 * ── The duplication this removes ────────────────────────────────────────────
 *
 * A failing tool call commits the SAME error twice: once as
 * `process:cmd:failed` (kernel telemetry, which drives the tool-call row's
 * error state and prints the message under the call), and once as
 * `axon:error` in the human log. Both carry the same code, the same message
 * and the same `commandId`. The second is a copy, and it renders as a
 * free-floating red card with nothing but `AX-CAPSULE-018` on it — detached
 * from the call it belongs to, and saying less than the row already said.
 *
 * ── Why a tool failure is not a session error ───────────────────────────────
 *
 * A tool that throws is the ORDINARY path, not an incident. The model reads
 * the failure and adapts — retries, picks a different file, tells the user
 * what it found. `CAPSULE_CMD_FAILED`'s own definition says so ("the ordinary
 * failure path for an agent-emitted block", severity `degraded`). Reading a
 * file that turns out not to exist is how an agent LEARNS the file does not
 * exist; presenting that to the user as a runtime error says the system broke
 * when nothing did.
 *
 * Same reasoning as `format-violation` in `isEntryVisible` below: machinery
 * the model is already handling, which the user can neither act on nor
 * interpret, and which is not hidden — it is shown, on the row it happened on.
 *
 * ── Why `commandId`, and not the code or the severity ───────────────────────
 *
 * `commandId` is the JOIN KEY the fold already uses to attach activity rows to
 * their tool call (`attachActivities`), so its presence is the precise claim
 * being made here: this error belongs to a specific command, and that
 * command's row is rendering it. Matching on `AX-CAPSULE-018` would hide the
 * same code raised somewhere with no row to carry it, and matching on
 * `severity: "degraded"` would silence 25 unrelated codes across every
 * subsystem — both hide errors that have nowhere else to appear, which is the
 * failure mode worth avoiding here.
 */
function isToolCallFailure(entry: AxonSessionEvent): boolean {
    if (entry.type !== "axon:error") return false
    const error = errorOf(entry)
    if (!error) return false
    const context = (error as { context?: unknown }).context
    if (!context || typeof context !== "object") return false
    return typeof (context as { commandId?: unknown }).commandId === "string"
}

/** The AxonError carried by an event, duck-typed — it crosses the wire as plain data. */
function errorOf(entry: AxonSessionEvent): Record<string, unknown> | null {
    const error = (entry.data as { error?: unknown } | undefined)?.error
    if (!error || typeof error !== "object") return null
    if ((error as { isAxonError?: unknown }).isAxonError !== true) return null
    return error as Record<string, unknown>
}

/**
 * A failure the RUNTIME already absorbed, which the user cannot act on.
 *
 * ── The rule ────────────────────────────────────────────────────────────────
 *
 * `severity: "degraded"` is the error map's own word for "this did not stop
 * anything" — the operation failed, something else carried on, and the system
 * is still doing its job. A `fatal` error means work STOPPED: the capsule
 * could not boot, the engine could not be reached, a module would not load.
 * Only the second kind is news.
 *
 * ── Why this is not covered by `isToolCallFailure` ──────────────────────────
 *
 * That one asks a narrower question — "is this error already drawn on a
 * tool-call row" — and answers it precisely, via the `commandId` join key the
 * fold uses. It is exactly right for what it covers, and it covers only
 * errors that HAVE a row.
 *
 * A degraded failure with no row has nowhere to be drawn, and the previous
 * rule let it through as a full-width red card by default. `BUS_HANDLER_FAILED`
 * is the case in hand: a plugin's event handler threw, the remaining handlers
 * ran, the agent continued — and the user got an incident report for a
 * subsystem they have never heard of and cannot fix. Thirty-two of them in the
 * sessions on this machine.
 *
 * ── Why not hidden outright ─────────────────────────────────────────────────
 *
 * Same reasoning as the tool-call rule directly above: `verbose` still shows
 * it. This is triage, not suppression — the record stays durable in the
 * session log either way, and someone who has asked to see everything is
 * asking about precisely this.
 */
function isAbsorbedFailure(entry: AxonSessionEvent): boolean {
    const error = errorOf(entry)
    return error?.severity === "degraded"
}

/** Work STOPPED. Never suppressed, whatever else is true of the error. */
function isFatal(entry: AxonSessionEvent): boolean {
    return errorOf(entry)?.severity === "fatal"
}

const SHOWN: Record<Verbosity, ReadonlySet<EventLevel>> = {
    quiet: new Set(["error"]),
    normal: new Set(["error", "info"]),
    verbose: new Set(["error", "info", "debug"]),
}

export function isVisible(entry: AxonSessionEvent, verbosity: ResolvedVerbosity): boolean {
    // Reattaching to the same session is transport bookkeeping, not a turn in
    // the conversation. Repeated reconnects must not fill the transcript.
    if (entry.type === "axon:session:restored") return false
    // Hidden at normal verbosity, never at `verbose`: it is a duplicate rather
    // than noise, so someone who has asked to see everything should still get
    // it — and it is the one view where seeing both halves of the same failure
    // is the point.
    if (verbosity.session !== "verbose") {
        // FATAL always wins. Work stopped, and neither "a tool-call row is
        // drawing this" nor anything else is a reason to withhold that — a
        // capsule that dies mid-tool-call carries a commandId and is still
        // the most important thing on the screen.
        if (isFatal(entry)) return SHOWN[verbosity.session].has(eventLevel(entry.type))

        // Two shapes of "already handled", both hidden for the same reason and
        // both recoverable at `verbose`: one is drawn on its own tool-call row,
        // the other never stopped anything.
        if (isToolCallFailure(entry)) return false
        if (isAbsorbedFailure(entry)) return false
    }
    return SHOWN[verbosity.session].has(eventLevel(entry.type))
}

/** Kernel lifecycle/engine telemetry belongs on the kernel log page unless explicitly requested. */
export function isKernelVisible(_entry: AxonKernelEvent, verbosity: ResolvedVerbosity): boolean {
    return verbosity.kernel
}

/**
 * Entry types this timeline knows how to draw.
 *
 * Kept beside the filter rather than inferred from `entry-event.vue`, whose
 * switches fall through to a default glyph — which is precisely how two
 * model-facing entries ended up on screen as bare bullets.
 */
const RENDERED_ENTRIES = new Set<string>([
    "cognet:stimulus:text", "cognet:stimulus:audio", "cognet:stimulus:visual", "cognet:stimulus:vector",
    "cognet:output:text", "cognet:output:audio", "cognet:output:visual", "cognet:output:vector",
    "cognet:action:typescript", "cognet:action:result", "cognet:output:step", "cognet:output:step:result",
    "axon:interrupt", "axon:system:message",
    "subagent:start", "subagent:end",
])

/** Entry filter — everything is content; hot-reload's duplicate summary is the one opt-out. */
export function isEntryVisible(entry: AxonEntry, verbosity: ResolvedVerbosity): boolean {
    // Cognition-visible only — the model needs this in its context window
    // (a hard-reload changed its scope mid-session), but reload-event.vue
    // already renders the human-facing summary ("reloaded: N tools") from
    // the session's own axon:reload:complete event. Showing both duplicates the
    // same fact once tersely and once as a full sentence.
    if (entry.type === "axon:system:message" && (entry.data as { type?: string }).type === "hot-reload") return false

    // A format violation is a retry the model performs, not an error the user
    // watches it make. The model reads it in the next tick's <system> block
    // and corrects; surfacing it here would show machinery nobody can act on,
    // and (when it was briefly emitted as agent text) put a diagnostic in the
    // agent's own voice.
    if (entry.type === "axon:system:message" && (entry.data as { type?: string }).type === "format-violation") return false

    // The rejected reply itself, for the same reason and more so: it is the
    // model's own discarded output, kept so the RETRY can see what it sent.
    // The user has no use for a draft that never became a message — and
    // because nothing here renders it, it came out as an empty bullet with
    // nothing beside it, which is what sent us looking for a runtime bug that
    // was not there.
    if (entry.type === "axon:system:malformed") return false

    // The turn boundary the model declared. It is committed so the MODEL can
    // read its own `<done/>` back — the one block it read a rule about every
    // call and never saw itself use — and it carries no payload, so rendering
    // it produced a bare `·` with nothing beside it, once per turn.
    //
    // The user already sees a turn end: the agent stops and the prompt
    // returns.
    if (entry.type === "axon:agent:done") return false

    // An entry type nobody taught this component to draw is NOT shown.
    //
    // `entry-event.vue` ends its glyph switch with `default: "·"` and its text
    // switch with an empty string, so an unrecognised type renders as a bare
    // bullet with nothing beside it. That shipped twice — once for
    // `axon:system:malformed`, once for `axon:agent:done` — because both were
    // added for the MODEL to read and nothing here said what the user should
    // see.
    //
    // Denying by default turns that into a missing line rather than a
    // meaningless one, and a new entry that should be visible is added here
    // deliberately.
    return RENDERED_ENTRIES.has(entry.type)
}

/** True when the send rejection is already represented by the session's canonical error event. */
export function hasMatchingSessionError(events: AxonSessionEvent[], error: Error | null): boolean {
    if (!error) return false
    const live = error as Error & { code?: unknown }
    return events.some(event => {
        if (event.type !== "axon:error") return false
        const candidate = (event.data as { error?: unknown }).error
        if (candidate === error) return true
        if (!candidate || typeof candidate !== "object") return false
        const persisted = candidate as { message?: unknown; code?: unknown }
        if (persisted.message !== live.message) return false
        return persisted.code === undefined || live.code === undefined || persisted.code === live.code
    })
}
