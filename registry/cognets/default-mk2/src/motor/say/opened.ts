import type { Brief, Opened } from "@arcforge/cognet/interfaces/converse@1"

declare global {
    interface CognetStoreSchema {
        /** The conversation each session had, by the session's id. */
        [key: `conversation.${string}`]: string
    }
}

/** This session's conversation: the one it had, gone on with, or a new one — remembered either way, for the next time it is opened. */
export async function opened(model: { open(brief: Brief): Promise<Opened> }, instructions: string): Promise<{ id: string; opened: true }> {
    const key = `conversation.${kernel.store.session.id}` as const
    const before = await kernel.store.get(key)
    const { id } = await model.open({ instructions: instructions, runs: true, ...(before !== null ? { resume: before } : {}) })
    if (id !== before) await kernel.store.set(key, id)
    return { id: id, opened: true }
}
