import { err, errorMap, isAxonError } from "@arcforge/err"
import { Artifacts } from "../catalog"
import type { HubT } from "../hub"
import type { InventoryT } from "../inventory"
import type { CodeT } from "../python"
import type { ResidenceT } from "../residence"
import type { RuntimesT } from "../runtimes"
import { parseSpecifier } from "../specifier"
import type { InstallableRuntime, ModelRecord } from "../types"
import { ask } from "./asks"
import type { ResultsT } from "./results"
import type { TrialAnswer, TrialEvent, TrialNeed, TrialRan, TrialRequest, TrialTiming } from "./types"

/**
 * Trial — any model, asked one thing by a person who wants to see what it
 * does.
 *
 * Every model is asked in the same shape and answers in the same shape,
 * whatever runs it. What stands in the way — it is not here, its runtime is
 * not, it brings code of its own — is an answer and not a failure, since a
 * person can do something about each.
 */
export function Trial(opts: { inventory: InventoryT; residence: ResidenceT; runtimes: RuntimesT; hub: HubT; code: CodeT; results: ResultsT }) {
    const artifacts = Artifacts()
    /**
     * What was loaded to be tried, and would otherwise stay a while. One goes
     * before the next is loaded: models are compared one after another, and two
     * seldom fit. What anything else on this machine loaded is never touched.
     */
    const loaded = new Set<string>()

    /** What is on this machine of a repository that something here could run. Of several files, the one a download would have picked. */
    async function held(model: string): Promise<ModelRecord | null> {
        const wanted = parseSpecifier(model)
        const all = (await opts.inventory.refresh()).filter(record => {
            const at = parseSpecifier(record.id)
            return record.runtime !== null && at.scheme === wanted.scheme && at.owner === wanted.owner && at.name === wanted.name
        })
        const file = artifacts.chat(all.map(({ id }) => id), Object.fromEntries(all.map(({ id, bytes }) => [id, bytes ?? Infinity])))?.file
        return all.find(({ id }) => id === file) ?? all[0] ?? null
    }

    async function toGet(model: string): Promise<TrialNeed> {
        const { owner, name, scheme } = parseSpecifier(model)
        if (scheme !== "hf") throw err("MODEL_NO_RUNTIME", { detail: `${model} is Ollama's, and only what comes from Hugging Face can be tried here yet` })
        const detail = await opts.hub.model(`${owner}/${name}`)
        if (detail.verdict.state === "no") throw err("MODEL_NO_RUNTIME", { detail: `it cannot run here yet: ${detail.verdict.why}` })
        const variant = detail.variants.find(({ preferred }) => preferred) ?? detail.variants[0]
        if (!variant) throw err("MODEL_NO_RUNTIME", { detail: `${model} has nothing here to download` })
        return { kind: "download", file: variant.file, label: variant.label, bytes: variant.bytes }
    }

    /** The first thing in the way, or null. */
    async function need(model: string, record: ModelRecord | null): Promise<TrialNeed | null> {
        if (!record) return toGet(model)
        const runtime = opts.runtimes.state().find(({ id }) => id === record.runtime)
        if (runtime && !runtime.installed) return { kind: "runtime", runtime: runtime.id satisfies InstallableRuntime }
        const code = record.runtime === "python" && record.path !== null ? opts.code.of(record.path) : null
        return code && !code.allowed ? { kind: "code", files: code.files } : null
    }

    async function makeRoom(keep: string): Promise<void> {
        for (const model of loaded) {
            if (model === keep || opts.residence.busy(model)) continue
            loaded.delete(model)
            await opts.residence.unload(model)
        }
    }

    return {
        /** Ask it. Ends with what it needs, or with its answer. */
        async *ask(request: TrialRequest, signal: AbortSignal = new AbortController().signal): AsyncGenerator<TrialEvent> {
            const record = await held(request.model)
            const first = await need(request.model, record)
            if (first || !record) return yield { type: "needs", need: first ?? await toGet(request.model) }

            const cold = !opts.residence.has(record.id)
            const begun = performance.now()
            if (cold) {
                yield { type: "stage", stage: "loading" }
                await makeRoom(record.id)
                loaded.add(record.id)
            }
            let asked = begun
            let wrote: number | null = null
            let bytes: number | null = null
            let answer: TrialAnswer | null = null
            try {
                for await (const event of opts.residence.use(record.id, weight => { asked = performance.now(); bytes = weight.bytes; return ask(weight, request, signal) }, signal)) {
                    if (event.type === "answer") { answer = event.answer; continue }
                    if (event.type === "more") wrote ??= performance.now()
                    yield event
                }
                if (!answer) throw err("MODEL_RUN_FAILED", { detail: `${record.id} ended without an answer` })
            } catch (cause) {
                if (!signal.aborted && !misasked(cause)) opts.results.note(request.model, { at: Date.now(), problem: cause instanceof Error ? cause.message : String(cause), timing: null, ran: null, bytes: null })
                throw cause
            }
            const ended = performance.now()
            const now = opts.residence.current.find(({ id }) => id === record.id)
            const timing: TrialTiming = { load: cold ? asked - begun : null, first: wrote === null ? null : wrote - asked, total: ended - asked }
            const ran: TrialRan = { id: record.id, runtime: record.runtime ?? "", device: now?.device ?? null, note: now?.deviceNote ?? null }
            opts.results.note(request.model, { at: Date.now(), problem: null, timing: timing, ran: ran, bytes: bytes })
            yield { type: "done", answer: answer, timing: timing, ran: ran }
        },

        /** Let a model's own code run, as it is now. Code that changes is asked about again. */
        async allow(model: string): Promise<void> {
            const record = await held(model)
            if (!record?.path) throw err("MODEL_NOT_CACHED", { detail: `${model} is not on this machine` })
            opts.code.allow(record.path)
        },
    }
}

export type TrialT = ReturnType<typeof Trial>

/** Whether it was the question that was wrong, which says nothing about the model. */
function misasked(cause: unknown): boolean {
    return isAxonError(cause) && cause.code === errorMap.MODEL_INPUT_INVALID.code
}
