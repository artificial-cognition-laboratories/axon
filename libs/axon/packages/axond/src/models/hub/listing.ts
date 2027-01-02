import { parseSpecifier } from "../specifier"
import type { ModelRecord } from "../types"
import { estimateBytes, fitFor } from "../fit"
import type { MachineT } from "../../machine"
import type { InventoryT } from "../inventory"
import type { ResidenceT } from "../residence"
import type { ResultsT } from "../trial"
import type { HfModel } from "./huggingface"
import { formats, halved, type VerdictT } from "./verdict"
import type { HubDetail, HubLocal, HubModel } from "./types"

/** Bytes a parameter costs at the quantisation a GGUF download prefers (Q4_K_M is about 4.8 bits). */
const GGUF_BYTES_PER_PARAM = 0.6

/** Tags a card already shows in its own place, or that say nothing to a person choosing a model. */
const SHOWN = new Set(["gguf", "onnx", "safetensors", "pytorch", "endpoints_compatible", "autotrain_compatible", "text-generation-inference", "eval-results", "region:us", "region:eu"])

/**
 * Listing — a model as a source lists it, judged against this machine: what
 * it would cost, whether it fits, whether it runs here, what is already held.
 *
 * Separate from the transport because a listing is the same on every box and
 * this is not — the ceiling moves with a slider, the inventory with a download.
 */
export function Listing(opts: { verdict: VerdictT; machine: MachineT; inventory: InventoryT; residence: ResidenceT; results: Pick<ResultsT, "all"> }) {
    function ceiling(): number | null {
        return opts.machine.budget.current() ?? opts.machine.hardware.current().vram
    }

    /** What is on disk of a repository, and whether any of it is loaded. */
    function local(owner: string, name: string): HubLocal {
        const held = opts.inventory.current.filter(entry => {
            const parsed = parseSpecifier(entry.id)
            return parsed.owner === owner && parsed.name === name
        })
        return { cached: held.length > 0, resident: held.some(entry => opts.residence.has(entry.id)), tried: opts.results.all()[`hf:${owner}/${name}`] ?? null }
    }

    function model(raw: HfModel): HubModel {
        const [owner, name] = raw.id.split("/") as [string, string]
        const tags = raw.tags ?? []
        const files = (raw.siblings ?? []).map(file => file.rfilename)
        const task = raw.pipeline_tag ?? null
        const verdict = opts.verdict.of({ task: task, tags: tags, files: files, architecture: raw.gguf?.architecture ?? null })
        const params = raw.safetensors?.total ?? gguf(name, raw.gguf?.total)
        const bytes = verdict.state !== "no" && verdict.runtime === "llama.cpp"
            ? params !== null ? Math.round(params * GGUF_BYTES_PER_PARAM) : null
            : verdict.state !== "no" && verdict.runtime === "python" ? halved(raw.safetensors?.totalFileSize ?? null, raw.safetensors?.total ?? null)
                : raw.safetensors?.totalFileSize ?? null
        const library = raw.library_name ?? null
        return {
            id: `hf:${raw.id}`,
            source: "huggingface",
            repo: raw.id,
            owner: owner,
            name: name,
            task: task,
            library: library,
            tags: tags.filter(tag => !tag.includes(":") && !SHOWN.has(tag) && tag !== library && tag !== task && !/^[a-z]{2,3}$/.test(tag)),
            license: tags.find(tag => tag.startsWith("license:"))?.slice("license:".length) ?? null,
            params: params,
            formats: formats(files, tags),
            bytes: bytes,
            downloads: raw.downloads ?? null,
            likes: raw.likes ?? null,
            trending: raw.trendingScore ?? null,
            updatedAt: raw.lastModified ? Date.parse(raw.lastModified) : null,
            createdAt: raw.createdAt ? Date.parse(raw.createdAt) : null,
            gated: raw.gated !== undefined && raw.gated !== false,
            verdict: verdict,
            fit: fitFor(bytes, ceiling()),
            local: local(owner, name),
        }
    }

    return {
        model: model,
        local: local,
        ceiling: ceiling,

        /** What is on disk, as the same kind of thing a registry lists: one for each repository, however many of its files are here. */
        held(entries: readonly ModelRecord[]): HubModel[] {
            const repositories = new Map<string, ModelRecord[]>()
            for (const entry of entries) {
                const at = parseSpecifier(entry.id)
                const id = `${at.scheme}:${at.owner}/${at.name}`
                repositories.set(id, [...(repositories.get(id) ?? []), entry])
            }
            return [...repositories].map(([id, files]) => {
                const { owner, name } = parseSpecifier(files[0]!.id)
                const runtime = files.find(file => file.runtime !== null)?.runtime ?? null
                const bytes = files.every(file => file.bytes !== null) ? files.reduce((sum, file) => sum + file.bytes!, 0) : null
                return {
                    id: id, source: "huggingface" as const, repo: `${owner}/${name}`, owner: owner, name: name,
                    task: taskOf(files[0]!), library: null, tags: [], license: null,
                    params: gguf(name, undefined), formats: formats(files.flatMap(file => file.path ?? []), []), bytes: bytes,
                    downloads: null, likes: null, trending: null, updatedAt: null, createdAt: null, gated: false,
                    verdict: runtime
                        ? { state: "runs" as const, runtime: runtime, why: `loaded by ${runtime}` }
                        : { state: "no" as const, why: "no runtime here loads what was downloaded" },
                    fit: fitFor(bytes, ceiling()),
                    local: local(owner, name),
                }
            }).sort((a, b) => a.name.localeCompare(b.name))
        },

        /** A repository in full: its card, every file with its size, and each way of downloading it. */
        detail(raw: HfModel, readme: string | null): Omit<HubDetail, "sealed"> {
            const listed = model(raw)
            const tags = raw.tags ?? []
            const sizes = Object.fromEntries((raw.siblings ?? []).flatMap(file => typeof file.size === "number" ? [[file.rfilename, file.size]] : []))
            const files = (raw.siblings ?? []).map(file => file.rfilename)
            const variants = opts.verdict.variants({ task: listed.task, tags: tags, files: files, architecture: raw.gguf?.architecture ?? null, params: raw.safetensors?.total ?? null, sizes: sizes }, ceiling())
            const preferred = variants.find(variant => variant.preferred) ?? null
            const bytes = preferred?.bytes ?? listed.bytes
            return {
                ...listed,
                bytes: bytes,
                fit: preferred?.fit ?? fitFor(bytes, ceiling()),
                readme: readme,
                files: (raw.siblings ?? []).map(file => ({ path: file.rfilename, bytes: file.size ?? null })),
                variants: variants,
                baseModels: list(raw.cardData?.base_model),
                datasets: list(raw.cardData?.datasets),
                languages: list(raw.cardData?.language),
                papers: tags.filter(tag => tag.startsWith("arxiv:")).map(tag => tag.slice("arxiv:".length)),
                architecture: raw.gguf?.architecture ?? raw.config?.model_type ?? null,
                context: raw.gguf?.context_length ?? null,
            }
        },
    }
}

export type ListingT = ReturnType<typeof Listing>

/** What a weight on disk is for, in Hugging Face's words, as far as what it takes and gives says. */
function taskOf(model: ModelRecord): string | null {
    if (model.task !== null) return model.task
    if (model.capability === "chat") return "text-generation"
    if (model.capability === "embedding") return "feature-extraction"
    if (model.in.includes("audio") && model.out.includes("text")) return "automatic-speech-recognition"
    if (model.in.includes("text") && model.out.includes("audio")) return "text-to-speech"
    return null
}

/**
 * A GGUF repository's parameters. Hugging Face reads them from one file, which
 * in a repository of several may be a helper: a 35B model came back as the 27M
 * of its LoRA. A count far under the one in the name is that.
 */
function gguf(name: string, total: number | undefined): number | null {
    const bytes = estimateBytes(name)
    const named = bytes === null ? null : bytes / 2
    if (total === undefined) return named
    return named !== null && total < named / 2 ? named : total
}

function list(value: string | string[] | undefined): string[] {
    if (Array.isArray(value)) return value
    return value ? [value] : []
}
