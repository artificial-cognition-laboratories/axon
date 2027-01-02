import type { TrialResult } from "../trial"
import type { InstallableRuntime, ModelFit } from "../types"

/** Where a model is listed. */
export type HubSource = "huggingface" | "ollama"

/** How a search is ordered. Hugging Face's own orders, named for a person. */
export type HubSort = "trending" | "downloads" | "likes" | "updated" | "created"

/**
 * One search, as Hugging Face asks it.
 *
 * Every field is a value Hugging Face itself defines — a task is a
 * `pipeline_tag` id, a library is its `library` id, a tag is any other tag id
 * (`license:mit`, `en`, `decision-model`). Nothing here is ours to collapse,
 * so a model Hugging Face can show is a model this can find.
 */
export type HubQuery = {
    /** One source alone. Left out, every source answers in one list, each model marked with its own. */
    source?: HubSource
    text: string
    sort: HubSort
    task?: string
    library?: string
    /** Every one must hold. */
    tags?: string[]
    author?: string
    /** Parameter count, in parameters. */
    params?: { min?: number; max?: number }
    /** The page after this one, as the last page named it. */
    cursor?: string
}

/**
 * Whether this machine can run it, and why not when it cannot.
 *
 * A label on a model, never a reason to hide one: every "no" names what is
 * missing, which is also the list of what to build next. A prediction from the
 * repository's files — loading it is what finally proves it.
 */
export type HubVerdict =
    | { state: "runs"; runtime: InstallableRuntime | "ollama"; why: string }
    | { state: "runtime"; runtime: InstallableRuntime; why: string }
    | { state: "no"; why: string }

/** What this machine already holds of it, and how it did when it was last tried here. */
export type HubLocal = { cached: boolean; resident: boolean; tried: TrialResult | null }

/** One model in a list. */
export type HubModel = {
    /** The specifier the daemon acquires it by — `hf:owner/name`, `ollama:name`. */
    id: string
    source: HubSource
    /** `owner/name` on Hugging Face; the name alone on Ollama. */
    repo: string
    owner: string
    name: string
    task: string | null
    library: string | null
    /** Its tags, as the source gives them, minus ones shown elsewhere. */
    tags: string[]
    license: string | null
    params: number | null
    /** What the weights are stored as — `gguf`, `onnx`, `safetensors`, `pytorch`. */
    formats: string[]
    /** Memory it would take, estimated: exact only once its files are read. */
    bytes: number | null
    downloads: number | null
    likes: number | null
    trending: number | null
    updatedAt: number | null
    createdAt: number | null
    /** Whether Hugging Face asks for an agreement before the files can be read. */
    gated: boolean
    verdict: HubVerdict
    fit: ModelFit
    local: HubLocal
}

export type HubPage = {
    models: HubModel[]
    next: string | null
    /** Sources that should have answered and could not, and why. The rest of the list stands without them. */
    missing: { source: HubSource; why: string }[]
}

/** One file in a repository. */
export type HubFile = { path: string; bytes: number | null }

/** One way of downloading it — a GGUF quantisation, or the whole ONNX set. */
export type HubVariant = { file: string | null; label: string; bytes: number | null; fit: ModelFit; preferred: boolean }

/** One model in full. */
export type HubDetail = HubModel & {
    readme: string | null
    /** Hugging Face shows its card only to those who have agreed to its terms. */
    sealed: boolean
    files: HubFile[]
    variants: HubVariant[]
    baseModels: string[]
    datasets: string[]
    languages: string[]
    papers: string[]
    architecture: string | null
    context: number | null
}

/** One value a filter can take. */
export type HubFacet = { id: string; label: string; group?: string }

/** Hugging Face's own classification, as it publishes it. */
export type HubFacets = {
    tasks: HubFacet[]
    libraries: HubFacet[]
    licenses: HubFacet[]
    languages: HubFacet[]
    other: HubFacet[]
}
