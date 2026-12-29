import type { AxonTransformDriver, EngineCapability } from "@arcforge/types"
import { failure } from "../shared"

/** Where a source answers decision models, and which of its models are reached there. */
export type DecisionsDefinition = {
    /** The endpoint: `{ model, state, questions }` in, `{ answers, usage }` out. */
    url: string
    /** The decision models it serves. Its model list does not carry them, so the source names them here. */
    models: readonly string[]
}

type DecisionsOpts = {
    /** The provider's route name. */
    provider: string
    definition: DecisionsDefinition
    /** The provider's credential, resolved at each call. */
    key(): Promise<string>
}

/**
 * Decisions — a source's decision models, as transforms.
 *
 * A decision model answers questions about a state with a choice or a score
 * and the probability of every option, in a fraction of the time a chat model
 * takes to write the same answer as text. It is one HTTP call with no
 * stream, so it is a transform: `{ state, questions }` in, `{ answers }` out,
 * in the source's own shapes — mapping them onto an interface is the
 * service's job. A decision model has one upstream, its maker, so a pin to
 * upstreams (`only`) governs the source's chat routing and not these.
 */
export function Decisions(opts: DecisionsOpts) {
    return {
        capabilities(): EngineCapability[] {
            return opts.definition.models.map(model => ({
                id: model,
                provider: opts.provider,
                name: model,
                type: "transform" as const,
                in: ["text" as const],
                out: ["decisions" as const],
                structured: true,
                local: false,
            }))
        },

        owns(id: string): boolean {
            return opts.definition.models.includes(id)
        },

        driver(model: string): AxonTransformDriver {
            return {
                kind: "transform",
                async transform(input, call) {
                    const asked = input as { state?: unknown; questions?: unknown } | null
                    if (asked?.state === undefined || typeof asked.questions !== "object" || asked.questions === null) {
                        throw failure({ code: "INVALID_REQUEST", message: `${model}: a decision takes { state, questions }`, retryable: false, provider: opts.provider })
                    }
                    const response = await fetch(opts.definition.url, {
                        method: "POST",
                        headers: { Authorization: `Bearer ${await opts.key()}`, "Content-Type": "application/json" },
                        body: JSON.stringify({ model: model, state: asked.state, questions: asked.questions }),
                        ...(call?.signal ? { signal: call.signal } : {}),
                    })
                    if (!response.ok) {
                        throw failure({ code: response.status === 429 ? "RATE_LIMIT" : response.status >= 500 ? "TRANSPORT" : "INVALID_REQUEST",
                            message: `${model} answered ${response.status}: ${(await response.text()).slice(0, 500)}`,
                            retryable: response.status === 429 || response.status >= 500, provider: opts.provider, status: response.status })
                    }
                    const body = await response.json() as { answers?: Record<string, unknown> }
                    if (!body.answers) throw failure({ code: "TRANSPORT", message: `${model} answered without answers: ${JSON.stringify(body).slice(0, 500)}`, retryable: false, provider: opts.provider })
                    const missing = Object.keys(asked.questions).filter(id => body.answers![id] === undefined)
                    if (missing.length > 0) throw failure({ code: "TRANSPORT", message: `${model} left ${missing.join(", ")} unanswered`, retryable: false, provider: opts.provider })
                    return { answers: body.answers }
                },
            }
        },
    }
}
