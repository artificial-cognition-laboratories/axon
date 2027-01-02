import { err } from "@arcforge/err"
import { fitFor } from "../fit"
import type { HubModel, HubPage, HubQuery } from "./types"

type OllamaTag = { name?: string; size?: number; modified_at?: string; capabilities?: string[] }

/** Ollama's library changes a few times a week, and every page of a blended list asks for it. */
const HELD_MS = 60 * 60 * 1000

/**
 * Ollama — the models Ollama's library lists, as a source of its own.
 *
 * Ollama publishes one list with no paging, so a search is a filter over it
 * and every page is the last. Its models are pulled and served by Ollama, not
 * acquired by this daemon, and each says so rather than offering a download
 * that would fail.
 */
export function Ollama(opts: { fetch: typeof fetch; ceiling(): number | null }) {
    let library: { at: number; tags: Promise<OllamaTag[]> } | null = null

    function tags(): Promise<OllamaTag[]> {
        if (library && Date.now() - library.at < HELD_MS) return library.tags
        const asking = read()
        library = { at: Date.now(), tags: asking }
        // The caller still gets the rejection; this only stops a failure being served for an hour.
        asking.catch(() => { if (library?.tags === asking) library = null })
        return asking
    }

    async function read(): Promise<OllamaTag[]> {
        let response: Response
        try {
            response = await opts.fetch("https://ollama.com/api/tags")
        } catch (cause) {
            throw err("MODEL_FETCH_FAILED", { detail: "Ollama's library could not be reached", cause: cause })
        }
        if (!response.ok) throw err("MODEL_FETCH_FAILED", { detail: `Ollama's library answered ${response.status}` })
        const raw = await response.json() as { models?: OllamaTag[] }
        if (!Array.isArray(raw.models)) throw err("MODEL_FETCH_FAILED", { detail: "Ollama's library answered without a list of models" })
        return raw.models
    }

    return {
        /** Whether a search asks only for what Ollama says of its models. It publishes no library, licence, language, maker or size in parameters. */
        answers: (query: HubQuery): boolean => !query.library && !query.author && !query.params && !query.tags?.length,

        async search(query: HubQuery): Promise<HubPage> {
            const text = query.text.trim().toLowerCase()
            const ceiling = opts.ceiling()
            const models = (await tags())
                .flatMap(tag => tag.name ? [model({ ...tag, name: tag.name }, ceiling)] : [])
                .filter(model => (text === "" || model.name.toLowerCase().includes(text)) && (!query.task || model.task === query.task))
            return { models: models, next: null, missing: [] }
        },
    }
}

export type OllamaT = ReturnType<typeof Ollama>

function model(tag: OllamaTag & { name: string }, ceiling: number | null): HubModel {
    // Ollama reports 0 for a size it does not publish: that is unknown, not an empty model.
    const bytes = tag.size && tag.size > 0 ? tag.size : null
    const capabilities = tag.capabilities ?? []
    return {
        id: `ollama:${tag.name}`,
        source: "ollama",
        repo: tag.name,
        owner: "ollama",
        name: tag.name,
        task: capabilities.includes("vision") ? "image-text-to-text" : "text-generation",
        library: null,
        tags: capabilities,
        license: null,
        params: null,
        formats: [],
        bytes: bytes,
        downloads: null,
        likes: null,
        trending: null,
        updatedAt: tag.modified_at ? Date.parse(tag.modified_at) : null,
        createdAt: null,
        gated: false,
        verdict: { state: "no", why: "pulled and served by Ollama — this daemon does not acquire Ollama models yet" },
        fit: fitFor(bytes, ceiling),
        local: { cached: false, resident: false, tried: null },
    }
}
