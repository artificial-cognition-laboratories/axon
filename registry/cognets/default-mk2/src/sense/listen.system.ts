/**
 * Listen — what the model has just done.
 *
 * One question at a time, for as long as a turn goes on: each answer lands,
 * moves the conversation on, and that asks again. Being stopped is not a
 * failure to hear. It lands as an answer with nothing in it, so the next
 * question is asked and hears how the turn ended.
 *
 * A model with something going beside the conversation may speak up by itself
 * when it is done. That is listened for too, and is not work.
 */
export default defineSystem({
    description: "what the model has just done",
    reads: ["conversation"],
    writes: ["batch"],
    uses: ["main"],

    async run({ services, signal, waiting }) {
        const talk = ecs.get("talk", "conversation")
        if (!talk || talk.id === "" || !(talk.working || talk.expecting)) return
        if (!talk.working) waiting()
        const land = (heard: number, happened: Batch["happened"], gone: boolean) => ecs.set({ id: "talk", components: { batch: { round: talk.round + 1, heard: heard, happened: happened, gone: gone } } })
        try {
            const { heard, happened } = await services.main.next(talk.id, talk.heard)
            land(heard, happened.map(({ usage, ...one }) => usage ? { ...one, usage: { ...usage, window: usage.window ?? 0 } } : one), false)
        } catch {
            land(talk.heard, [], !signal.aborted)
        }
    },
})
