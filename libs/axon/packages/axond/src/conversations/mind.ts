import { err, errorMap, isAxonError } from "@arcforge/err"
import type { AxonEventMap, AxonSessionEvent, EngineCapability, EngineEffort, EngineSelection } from "@arcforge/types"

/** A session's log, as its keeper holds it: read as it stands, and written to. */
export type SessionRecord = {
    readonly log: readonly AxonSessionEvent[]
    commit<K extends keyof AxonEventMap>(type: K, data: AxonEventMap[K]): Promise<unknown>
}

type MindOpts = {
    engines: EngineSelection
    /** The session's own log: where a change of mind is written, and read back from. */
    record: SessionRecord
}

/** A model someone can pick. `pin` is how it is written down: `codex:gpt-5.6-terra`. */
export type ModelChoice = {
    pin: string
    provider: string
    name: string
    /** Tokens it can hold. Absent when its provider does not say. */
    context?: number
    /** It can be shown pictures. */
    images: boolean
    /** It can be asked to think harder or less. */
    effort: boolean
    /** It runs on this machine. */
    local: boolean
}

/** What an agent thinks with now, and what it could. */
export type Thinking = { model: ModelChoice | null; effort: EngineEffort | null; choices: ModelChoice[] }

/** A change to what a session thinks with. Whatever is left out stays as it is. */
export type Change = { model?: string; effort?: EngineEffort | null }

/**
 * Mind — what one session's agent thinks with, and changing it for that
 * session alone. The change is written to the session's log, so taking the
 * session up again brings it back, and the agent's own config is untouched.
 */
export function Mind(opts: MindOpts) {
    const { engines, record } = opts

    async function apply(change: Change): Promise<void> {
        const name = change.model ?? now() ?? ""
        const started = Date.now()
        await record.commit("axon:model:start", { name: name })
        try {
            const before = now()
            if (change.model !== undefined) {
                if (change.model.startsWith("local:")) await engines.refresh("local")
                if (!await engines.select(change.model)) {
                    throw err("MODEL_UNAVAILABLE", { detail: `${change.model} is not among the models this agent can use`, context: { model: change.model } })
                }
            }
            if (change.effort !== undefined) engines.think(change.effort)
            await record.commit("axon:model:complete", {
                name: name, durationMs: Date.now() - started, changed: now() !== before, dropped: [],
                ...(change.effort !== undefined ? { effort: change.effort } : {}),
            })
        } catch (cause) {
            const failure = err(cause)
            await record.commit("axon:model:failed", { name: name, durationMs: Date.now() - started, error: failure })
            throw failure
        }
    }

    /** The pin of the model in use, or null for an agent that has none. */
    function now(): string | null {
        const role = engines.primary
        return role && engines.has(role) ? pin(engines.get(role).binding.capability) : null
    }

    return {
        async look(): Promise<Thinking> {
            // Asked first: it is what makes sure the providers have answered.
            const choices = (await engines.choices()).map(described)
            const current = now()
            return { model: choices.find(choice => choice.pin === current) ?? null, effort: engines.effort, choices: choices }
        },

        choose: apply,

        /**
         * Take up what this session was last told to think with. One that can no
         * longer be had leaves the agent on the model its config names, with the
         * failure in the log for the person to read: they can still talk to it.
         */
        async restore(): Promise<void> {
            const change = remembered(record.log)
            const model = change.model !== undefined && change.model !== now() ? { model: change.model } : {}
            const effort = change.effort !== undefined && change.effort !== engines.effort ? { effort: change.effort } : {}
            if (!("model" in model || "effort" in effort)) return
            await apply({ ...model, ...effort }).catch((cause: unknown) => { if (!isAxonError(cause) || cause.code !== errorMap.MODEL_UNAVAILABLE.code) throw cause })
        },
    }
}

export type MindT = ReturnType<typeof Mind>

function pin(capability: EngineCapability): string {
    return `${capability.provider}:${capability.id}`
}

function described(capability: EngineCapability): ModelChoice {
    return {
        pin: pin(capability),
        provider: capability.provider,
        name: capability.name,
        ...(capability.context !== undefined ? { context: capability.context } : {}),
        images: capability.in.includes("image"),
        effort: capability.effort === true,
        local: capability.local === true,
    }
}

/** The last model and the last effort a session was given, each on its own: one may be changed without the other. */
function remembered(log: SessionRecord["log"]): Change {
    const change: Change = {}
    for (const event of log) {
        if (event.type !== "axon:model:complete") continue
        const data = event.data as { name: string; effort?: EngineEffort | null }
        if (data.name) change.model = data.name
        if (data.effort !== undefined) change.effort = data.effort
    }
    return change
}
