import type { HubModel, HubPage, HubQuery } from "./types"
import type { OllamaT } from "./ollama"

/** Ollama's models a page carries beside Hugging Face's, and how many of Hugging Face's go between two of them. */
const SHARE = 12
const APART = 4

/**
 * Blend — two sources as one list.
 *
 * Ollama publishes no downloads, likes or trend, so there is no honest place
 * for its models in Hugging Face's order. They are spread evenly through it
 * instead, each marked as Ollama's, and the order of Hugging Face's own is
 * never touched.
 */
export function Blend(opts: { ollama: OllamaT; huggingface(query: HubQuery): Promise<HubPage> }) {
    return {
        async search(query: HubQuery): Promise<HubPage> {
            const at = place(query.cursor)
            const [listed, library] = await Promise.all([
                opts.huggingface({ ...query, cursor: at.cursor }),
                // One source down is told, not passed over, and does not take the other with it.
                opts.ollama.search(query).then(
                    page => ({ models: page.models, missing: [] as HubPage["missing"] }),
                    (cause: unknown) => ({ models: [] as HubModel[], missing: [{ source: "ollama" as const, why: cause instanceof Error ? cause.message : String(cause) }] }),
                ),
            ])
            // Hugging Face's last page takes all that is left of Ollama's: there is no page after it.
            const end = listed.next === null ? library.models.length : at.taken + SHARE
            return {
                models: spread(listed.models, library.models.slice(at.taken, end)),
                next: listed.next === null ? null : `${end}|${listed.next}`,
                missing: library.missing,
            }
        },
    }
}

/** How far each source has been read: `<Ollama's taken>|<Hugging Face's cursor>`. */
function place(cursor: string | undefined): { taken: number; cursor: string | undefined } {
    if (cursor === undefined) return { taken: 0, cursor: undefined }
    const bar = cursor.indexOf("|")
    return { taken: Number(cursor.slice(0, bar)), cursor: cursor.slice(bar + 1) }
}

function spread(ranked: readonly HubModel[], others: readonly HubModel[]): HubModel[] {
    const waiting = [...others]
    const list = ranked.flatMap((model, index) => (index + 1) % APART === 0 && waiting.length > 0 ? [model, waiting.shift()!] : [model])
    return [...list, ...waiting]
}
