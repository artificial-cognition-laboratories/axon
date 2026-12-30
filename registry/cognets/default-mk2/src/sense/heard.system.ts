import { shown } from "./heard/shown"

/**
 * Heard — what was said to this agent.
 *
 * It answers for every message until the turn that answered it is over, which
 * is long after this run: see `speak`, which says when. What a body publishes
 * is not someone speaking, and is done with at once.
 */
export default defineSystem({
    description: "what was said to the agent, and shown to it",
    reads: ["stimuli"],
    writes: ["message"],
    holds: true,

    run({ stimuli }) {
        const ignored: number[] = []
        for (const { type, data, time } of stimuli) {
            if (type === "cognet:stimulus:text" && !data.channel.startsWith("/")) ecs.set({ id: "talk", components: { message: { seq: time.seq, text: data.content, pictures: [] } } })
            else if (type === "cognet:stimulus:visual" && data.kind === "image" && !data.channel.startsWith("/")) ecs.set({ id: "talk", components: { message: { seq: time.seq, text: "", pictures: [shown(data.ref)] } } })
            else ignored.push(time.seq)
        }
        if (ignored.length > 0) kernel.emit("cognet:settled", { seqs: ignored })
    },
})
