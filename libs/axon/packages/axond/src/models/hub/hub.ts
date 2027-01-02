import { err } from "@arcforge/err"
import type { MachineT } from "../../machine"
import type { InventoryT } from "../inventory"
import type { ResidenceT } from "../residence"
import type { ResultsT } from "../trial"
import { Avatars } from "./avatars"
import { Blend } from "./blend"
import { HuggingFace } from "./huggingface"
import { Listing } from "./listing"
import { Ollama } from "./ollama"
import type { VerdictT } from "./verdict"
import type { HubDetail, HubFacets, HubModel, HubPage, HubQuery } from "./types"

export type HubOpts = {
    machine: MachineT
    inventory: InventoryT
    residence: ResidenceT
    verdict: VerdictT
    /** How each model did when it was tried here. */
    results: Pick<ResultsT, "all">
    /** Injected so a test never depends on either registry. */
    fetch?: typeof fetch
}

/** The formats a model is converted to that a runtime here reads. */
const CONVERTED = ["gguf", "onnx"] as const

const RANK: Record<HubModel["verdict"]["state"], number> = { runs: 0, runtime: 1, no: 2 }

/**
 * Hub — every model a registry can show, in the registry's own terms, each
 * labelled with whether it runs here.
 *
 * What to download is not this module's question; `Acquisition` owns that.
 * This is where someone looks, and nothing a source can list is hidden for
 * being something this machine cannot run yet.
 */
export function Hub(opts: HubOpts) {
    const doFetch = opts.fetch ?? fetch
    const huggingface = HuggingFace({ fetch: doFetch })
    const listing = Listing({ verdict: opts.verdict, machine: opts.machine, inventory: opts.inventory, residence: opts.residence, results: opts.results })
    const ollama = Ollama({ fetch: doFetch, ceiling: listing.ceiling })
    const blend = Blend({ ollama: ollama, huggingface: listed })
    const avatars = Avatars({ huggingface: huggingface })

    async function listed(query: HubQuery): Promise<HubPage> {
        const page = await huggingface.search(query)
        return { models: page.models.map(listing.model), next: page.next, missing: [] }
    }

    return {
        /** The filters a search can take, as Hugging Face classifies its models. */
        facets: (): Promise<HubFacets> => huggingface.facets(),

        /** One page of a search: one source's, or every source's in one list. */
        search(query: HubQuery): Promise<HubPage> {
            if (query.source === "ollama") return ollama.search(query)
            return query.source === "huggingface" || !ollama.answers(query) ? listed(query) : blend.search(query)
        },

        /** One Hugging Face repository in full — `owner/name`. */
        async model(repo: string): Promise<HubDetail> {
            const [raw, card] = await Promise.all([huggingface.model(repo), huggingface.readme(repo)])
            const detail = listing.detail(raw, card.text)
            // Kept from a stranger is how a gated model is. Any other should have shown it.
            if (card.refused && !detail.gated) throw err("MODEL_FETCH_FAILED", { detail: `Hugging Face would not show the card of ${repo}` })
            return { ...detail, sealed: card.refused }
        },

        /**
         * The same model in the forms a runtime here could load, as Hugging
         * Face relates them: what runs first, and of that what fits, then the
         * most downloaded.
         */
        async versions(repo: string): Promise<HubModel[]> {
            const pages = await Promise.all(CONVERTED.map(format => listed({
                text: "", sort: "downloads", tags: [`base_model:quantized:${repo}`, format],
            })))
            const unique = new Map(pages.flatMap(page => page.models).map(model => [model.id, model]))
            return [...unique.values()].sort((a, b) => RANK[a.verdict.state] - RANK[b.verdict.state] || Number(a.fit === "over") - Number(b.fit === "over") || (b.downloads ?? 0) - (a.downloads ?? 0))
        },

        /** Every model on this machine's disk, one for each repository. Asks no registry, so it answers with no network. */
        async held(): Promise<HubModel[]> {
            return listing.held(await opts.inventory.refresh())
        },

        /** Each account's picture, by name. Null for one that has none. */
        avatars: (owners: string[]): Promise<Record<string, string | null>> => avatars.of(owners),
    }
}

export type HubT = ReturnType<typeof Hub>
