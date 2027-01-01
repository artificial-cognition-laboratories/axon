import { err, errorMap, isAxonError } from "@arcforge/err"
import type { AxonEntry, AxonEventMap, AxonKernelEvent, AxonSessionEvent, EngineCapability, EngineEffort, EngineSelection } from "@arcforge/types"

/** A session's log, as its keeper holds it: read as it stands, and written to. */
export type SessionRecord = {
    readonly log: readonly AxonSessionEvent[]
    readonly kernelLog: readonly AxonKernelEvent[]
    /** The first kernel event still held; what came before is only on disk. */
    readonly kernelFloor: number
    readonly entries: readonly AxonEntry[]
    commit<K extends keyof AxonEventMap>(type: K, data: AxonEventMap[K]): Promise<unknown>
}

type MindOpts = {
    engines: EngineSelection
    /** The session's own log: where a change of mind is written, and read back from. */
    record: Pick<SessionRecord, "log" | "commit">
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
    /** The efforts it can be asked for, least first. Empty when asking changes nothing. */
    efforts: readonly EngineEffort[]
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
            // One effort may be asked of a model that has no such thing: that is then left to the model.
            const wanted = change.effort !== undefined ? change.effort : engines.effort
            const effort = wanted !== null && offered().includes(wanted) ? wanted : null
            const told = change.effort !== undefined || effort !== engines.effort
            engines.think(effort)
            await record.commit("axon:model:complete", {
                name: name, durationMs: Date.now() - started, changed: now() !== before, dropped: [],
                ...(told ? { effort: effort } : {}),
            })
        } catch (cause) {
            const failure = err(cause)
            await record.commit("axon:model:failed", { name: name, durationMs: Date.now() - started, error: failure })
            throw failure
        }
    }

    /** The efforts the model in use can be asked for. */
    function offered(): readonly EngineEffort[] {
        const role = engines.primary
        return role && engines.has(role) ? engines.get(role).binding.capability.efforts ?? [] : []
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
         * longer be had is still what it is set to, and what is said is refused
         * until another is chosen: the model its config names may be another
         * provider's, and nobody chose that for this conversation.
         */
        async restore(): Promise<void> {
            const change = remembered(record.log)
            const model = change.model !== undefined && change.model !== now() ? { model: change.model } : {}
            const effort = change.effort !== undefined && change.effort !== engines.effort ? { effort: change.effort } : {}
            if (!("model" in model || "effort" in effort)) return
            await apply({ ...model, ...effort }).catch(async (cause: unknown) => {
                if (change.model === undefined || !isAxonError(cause) || cause.code !== errorMap.MODEL_UNAVAILABLE.code) throw cause
                await engines.withhold(change.model)
            })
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
        efforts: capability.efforts ?? [],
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
