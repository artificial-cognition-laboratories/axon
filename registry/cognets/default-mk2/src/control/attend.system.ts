/**
 * Attend — what to do about what was heard.
 *
 * Everything heard goes to the model as soon as there is a brief to begin
 * with: into the turn it is in, or as the start of a new one. Things heard
 * together are said together.
 */
export default defineSystem({
    description: "what to do about what was heard",
    streams: ["message"],
    reads: ["brief"],
    recalls: ["waiting"],
    writes: ["utterance", "waiting"],

    run({ since }) {
        const before = ecs.get("talk", "waiting")?.messages ?? []
        const messages = [...before, ...since("message").map(one => one.value)]
        if (messages.length === 0) return
        const ready = ecs.get("talk", "brief") !== undefined
        ecs.set({ id: "talk", components: {
            waiting: { messages: ready ? [] : messages },
            utterance: ready ? { ref: crypto.randomUUID(), text: messages.flatMap(one => one.text || []).join("\n\n"), pictures: messages.flatMap(one => one.pictures), seqs: messages.map(one => one.seq) } : undefined,
        } })
    },
})
