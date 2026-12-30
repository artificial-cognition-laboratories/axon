/**
 * The slice of the Vercel AI SDK's provider spec this package depends on.
 *
 * ── Why it is spelled here rather than imported ───────────────────────────
 *
 * This is the narrow streaming seam Axon consumes, deliberately excluding
 * the SDK's agent/tool loop: Cognos owns those concerns.
 *
 * A real provider's model satisfies this structurally, so `anthropic("...")`
 * is assignable with no cast. What is NOT here is deliberate: no
 * `doGenerate`, no provider-run tools, no tool loop. A driver carries what a
 * model asks to have called and what came of it; whoever sent the request
 * decides, and does the calling.
 *
 * ── Version ──────────────────────────────────────────────────────────────
 *
 * Written against specification version "v4" (@ai-sdk/provider 4.x). The
 * version is CHECKED at construction rather than assumed: the spec has
 * renamed its stream parts before (v2 carried `textDelta`, v4 carries
 * `delta`), and a silent shape mismatch would surface as an agent that
 * streams nothing rather than as a failure anyone can read.
 */

/** What a `@ai-sdk/*` provider returns for one model id. */
export type SdkLanguageModel = {
    readonly specificationVersion: string
    readonly provider: string
    readonly modelId: string
    doStream(options: SdkCallOptions): PromiseLike<SdkStreamResult>
}

export type SdkCallOptions = {
    prompt: SdkMessage[]
    maxOutputTokens?: number
    temperature?: number
    abortSignal?: AbortSignal
    /** Reasoning effort, when the model exposes one. Ignored by models that do not. */
    reasoning?: "provider-default" | "none" | "minimal" | "low" | "medium" | "high" | "xhigh"
    tools?: Array<{ type: "function"; name: string; description?: string; inputSchema: object }>
    toolChoice?: { type: "auto" }
}

/** What a provider wants given back with something it wrote — a signature over its reasoning, say. Never read here. */
type SdkProviderData = Record<string, Record<string, unknown>>

/** A reply's own parts, in the order it wrote them. What is sent back so it can go on from its own calls. */
export type SdkReplyPart =
    | { type: "text"; text: string; providerOptions?: SdkProviderData }
    | { type: "reasoning"; text: string; providerOptions?: SdkProviderData }
    | { type: "tool-call"; toolCallId: string; toolName: string; input: unknown; providerOptions?: SdkProviderData }

/** The roles Axon renders. `tool` only ever answers calls this package reported. */
export type SdkMessage =
    | { role: "system"; content: string }
    | { role: "user"; content: Array<
        | { type: "text"; text: string }
        | { type: "file"; data: { type: "url"; url: URL } | { type: "data"; data: Uint8Array | string }; mediaType: string }
    > }
    | { role: "assistant"; content: SdkReplyPart[] }
    | { role: "tool"; content: Array<{ type: "tool-result"; toolCallId: string; toolName: string; output: { type: "text" | "error-text"; value: string } }> }

export type SdkStreamResult = {
    stream: ReadableStream<SdkStreamPart>
}

/**
 * The stream parts this adapter reads.
 *
 * A narrowed view of the spec's union — the parts a text-only, tool-free call
 * can produce, plus `error`, which must never be silently dropped. Unknown
 * part types are ignored by the adapter's switch rather than rejected: the
 * spec adds members (files, sources, tool approvals) and a driver that threw
 * on an unrecognized frame would break on a provider upgrade that changed
 * nothing it uses.
 */
export type SdkStreamPart =
    | { type: "text-delta"; id: string; delta: string; providerMetadata?: SdkProviderData }
    | { type: "reasoning-delta"; id: string; delta: string; providerMetadata?: SdkProviderData }
    | { type: "tool-call"; toolCallId: string; toolName: string; input: string; providerMetadata?: SdkProviderData }
    | { type: "response-metadata"; id?: string; modelId?: string }
    | { type: "finish"; finishReason: SdkFinishReason; usage: SdkUsage }
    | { type: "error"; error: unknown }
    | SdkIgnoredPart

/**
 * Frames the adapter reads past.
 *
 * Named individually rather than caught by a `{ type: string }` member: a
 * bare string tag absorbs every literal in the union, so `{ type:
 * "text-delta", delta: "x" }` would widen to it and `delta` would stop being
 * checked — the adapter would typecheck against a shape it does not actually
 * read. (`Exclude<string, "...">` does not help: excluding literals from
 * `string` yields `string` again.)
 *
 * The runtime switch still has a `default` branch, because the spec adds
 * members and a driver must not break on a frame it has never seen. This
 * union is what the adapter KNOWS it can skip; the default is what protects
 * it from the rest.
 */
export type SdkIgnoredPart =
    | { type: "stream-start"; warnings?: unknown[] }
    | { type: "text-start"; id: string }
    | { type: "text-end"; id: string; providerMetadata?: SdkProviderData }
    | { type: "reasoning-start"; id: string; providerMetadata?: SdkProviderData }
    | { type: "reasoning-end"; id: string; providerMetadata?: SdkProviderData }
    | { type: "raw"; rawValue: unknown }

export type SdkFinishReason = {
    unified: "stop" | "length" | "content-filter" | "tool-calls" | "error" | "other"
    raw: string | undefined
}

/**
 * Usage, as the spec reports it.
 *
 * Every count is `number | undefined` upstream, and that is carried rather
 * than defaulted: `AxonEngineMeta.tokens` is documented as absent when the
 * provider does not report usage, NEVER fabricated as zero, because a zero
 * that means "unknown" is indistinguishable from a zero that means "free".
 */
export type SdkUsage = {
    inputTokens: { total: number | undefined; cacheRead?: number | undefined }
    outputTokens: { total: number | undefined; reasoning?: number | undefined }
}
