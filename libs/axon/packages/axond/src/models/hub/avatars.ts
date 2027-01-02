import type { HuggingFaceT } from "./huggingface"

/**
 * Avatars — the picture of each account that publishes models, asked for once
 * and held while the daemon runs: a page names the same few makers over and
 * over, and Hugging Face counts every question.
 */
export function Avatars(opts: { huggingface: HuggingFaceT }) {
    const held = new Map<string, Promise<string | null>>()

    function one(owner: string): Promise<string | null> {
        const known = held.get(owner)
        if (known) return known
        const asking = opts.huggingface.avatar(owner)
        held.set(owner, asking)
        // The caller still gets the rejection; this only lets the next one ask again.
        asking.catch(() => held.delete(owner))
        return asking
    }

    return {
        async of(owners: readonly string[]): Promise<Record<string, string | null>> {
            return Object.fromEntries(await Promise.all([...new Set(owners)].map(async owner => [owner, await one(owner)] as const)))
        },
    }
}

export type AvatarsT = ReturnType<typeof Avatars>
