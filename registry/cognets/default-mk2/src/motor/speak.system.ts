import { spoken } from "./speak/spoken"

/**
 * Speak — put what the model said and did in the chat, in the order it did.
 *
 * And then say which messages the model has read, and which are finished
 * with: last, so that whoever was waiting for an answer has all of it.
 */
export default defineSystem({
    description: "put what the model said and did in the chat",
    streams: ["batch"],
    reads: ["conversation", "work"],
    recalls: ["reply"],
    writes: ["reply"],

    run({ since }) {
        const { reply, lines } = spoken({
            reply: ecs.get("talk", "reply")?.of ?? "",
            work: ecs.get("talk", "work"),
            batches: since("batch").map(one => one.value),
        })
        for (const line of lines) kernel.output(line.type, line.data as never)
        ecs.set({ id: "talk", components: { reply: { of: reply } } })

        const { read, settled, failed } = ecs.get("talk", "conversation")!
        if (read.length > 0) kernel.emit("cognet:taken", { seqs: read })
        if (settled.length > 0) kernel.emit("cognet:settled", { seqs: settled })
        if (failed.length > 0) kernel.emit("cognet:settled", { seqs: failed, failed: true })
    },
})
