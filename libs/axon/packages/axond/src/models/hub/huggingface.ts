import { err } from "@arcforge/err"
import type { HubFacet, HubFacets, HubQuery, HubSort } from "./types"

const API = "https://huggingface.co"

/** A search page is wide enough to whittle without a second request, narrow enough to answer at typing speed. */
const PAGE = 48

const DAY_MS = 24 * 60 * 60 * 1000

/** Hugging Face's sort keys, by the names a person reads. */
const SORTS: Record<HubSort, string> = {
    trending: "trendingScore",
    downloads: "downloads",
    likes: "likes",
    updated: "lastModified",
    created: "createdAt",
}

/**
 * What a list asks for of each model. `cardData` is left out: it carries a
 * model's whole language list and widget samples, kilobytes a row for fields
 * the tags already hold. The details page reads it.
 */
const LISTED = ["pipeline_tag", "library_name", "tags", "downloads", "likes", "trendingScore", "lastModified", "createdAt", "gated", "safetensors", "gguf", "siblings"]

/** A model as a Hugging Face list or detail gives it — only the fields read here. */
export type HfModel = {
    id: string
    pipeline_tag?: string
    library_name?: string
    tags?: string[]
    downloads?: number
    likes?: number
    trendingScore?: number
    lastModified?: string
    createdAt?: string
    gated?: boolean | string
    safetensors?: { total?: number; totalFileSize?: number }
    gguf?: { total?: number; architecture?: string; context_length?: number }
    siblings?: { rfilename: string; size?: number }[]
    config?: { model_type?: string; architectures?: string[] }
    cardData?: {
        license?: string | string[]
        base_model?: string | string[]
        datasets?: string | string[]
        language?: string | string[]
    }
}

/** HuggingFace — every request this daemon makes of the Hugging Face Hub, and nothing it decides about the answers. */
export function HuggingFace(opts: { fetch: typeof fetch }) {
    let classification: { at: number; facets: Promise<HubFacets> } | null = null

    /** An answer, whatever it says. */
    async function ask(path: string, what: string): Promise<Response> {
        try {
            return await opts.fetch(`${API}${path}`)
        } catch (cause) {
            throw err("MODEL_FETCH_FAILED", { detail: `Hugging Face could not be reached for ${what}`, cause: cause })
        }
    }

    async function get(path: string, what: string): Promise<Response> {
        const response = await ask(path, what)
        if (!response.ok) throw err("MODEL_FETCH_FAILED", { detail: `Hugging Face answered ${response.status} for ${what}` })
        return response
    }

    return {
        /** One page of a search, and the cursor to the next. */
        async search(query: HubQuery): Promise<{ models: HfModel[]; next: string | null }> {
            const params = new URLSearchParams({ limit: String(PAGE), sort: SORTS[query.sort], direction: "-1" })
            if (query.text.trim()) params.set("search", query.text.trim())
            if (query.task) params.set("pipeline_tag", query.task)
            if (query.library) params.set("library", query.library)
            if (query.author) params.set("author", query.author)
            for (const tag of query.tags ?? []) params.append("filter", tag)
            if (query.params && (query.params.min !== undefined || query.params.max !== undefined)) {
                params.set("num_parameters", [
                    ...(query.params.min !== undefined ? [`min:${query.params.min}`] : []),
                    ...(query.params.max !== undefined ? [`max:${query.params.max}`] : []),
                ].join(","))
            }
            for (const field of LISTED) params.append("expand[]", field)
            if (query.cursor) params.set("cursor", query.cursor)
            const response = await get(`/api/models?${params}`, "a search")
            return { models: await response.json() as HfModel[], next: next(response.headers.get("link")) }
        },

        /** One repository: its metadata and every file with its size. */
        async model(repo: string): Promise<HfModel> {
            const response = await get(`/api/models/${repo}?blobs=true`, repo)
            return await response.json() as HfModel
        },

        /** Where an account's picture is. Null when it has none, or there is no such account. */
        async avatar(owner: string): Promise<string | null> {
            // An organisation and a person are asked about in different places, and a name does not say which it is.
            for (const kind of ["organizations", "users"]) {
                const response = await ask(`/api/${kind}/${encodeURIComponent(owner)}/overview`, `the picture of ${owner}`)
                if (response.status === 404) continue
                if (!response.ok) throw err("MODEL_FETCH_FAILED", { detail: `Hugging Face answered ${response.status} for the picture of ${owner}` })
                const picture = (await response.json() as { avatarUrl?: string }).avatarUrl
                return picture ? new URL(picture, API).href : null
            }
            return null
        },

        /** Its model card, without the metadata block above it. Null when it has none. `refused`: there may be one, for someone who has agreed to its terms. */
        async readme(repo: string): Promise<{ text: string | null; refused: boolean }> {
            const response = await ask(`/${repo}/raw/main/README.md`, `the card of ${repo}`)
            if (response.status === 404) return { text: null, refused: false }
            if (response.status === 401 || response.status === 403) return { text: null, refused: true }
            if (!response.ok) throw err("MODEL_FETCH_FAILED", { detail: `Hugging Face answered ${response.status} for the card of ${repo}` })
            return { text: body(await response.text()), refused: false }
        },

        /**
         * The classification Hugging Face publishes: every task, library,
         * licence, language and the rest. Held for a day — it changes when
         * Hugging Face adds a task — and never held when the asking failed.
         */
        facets(): Promise<HubFacets> {
            if (classification && Date.now() - classification.at < DAY_MS) return classification.facets
            const asking = classify()
            classification = { at: Date.now(), facets: asking }
            // The caller still gets the rejection; this only stops a failure being served for a day.
            asking.catch(() => { if (classification?.facets === asking) classification = null })
            return asking
        },
    }

    async function classify(): Promise<HubFacets> {
        const response = await get("/api/models-tags-by-type", "its classification")
        const raw = await response.json() as Record<string, { id: string; label: string; subType?: string }[] | undefined>
        const of = (type: string): HubFacet[] => (raw[type] ?? []).map(tag => ({
            id: tag.id, label: tag.label, ...(tag.subType ? { group: tag.subType } : {}),
        }))
        return { tasks: of("pipeline_tag"), libraries: of("library"), licenses: of("license"), languages: of("language"), other: of("other") }
    }
}

export type HuggingFaceT = ReturnType<typeof HuggingFace>

/** The cursor in a `Link: <…>; rel="next"` header. */
function next(link: string | null): string | null {
    const match = link ? /<([^>]+)>;\s*rel="next"/.exec(link) : null
    return match ? new URL(match[1]!).searchParams.get("cursor") : null
}

/** A card without its `---` metadata block. */
function body(readme: string): string {
    if (!readme.startsWith("---")) return readme
    const end = readme.indexOf("\n---", 3)
    if (end === -1) return readme
    return readme.slice(readme.indexOf("\n", end + 1) + 1).replace(/^\s+/, "")
}
