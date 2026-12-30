import { opened } from "./say/opened"

/**
 * Say — tell the model what is new.
 *
 * Opens the conversation the first time: this session's, gone on with, when
 * it has had one. Whatever becomes of an utterance is told, since someone is
 * waiting on every message in it. A failure is the kernel's to show: it has
 * already raised it, and all there is to do here is not lose the message.
 */
export default defineSystem({
    description: "tell the model what is new",
    streams: ["utterance"],
    recalls: ["brief", "conversation"],
    writes: ["delivery"],
    uses: ["main"],

    async run({ since, services, signal }) {
        let id = ecs.get("talk", "conversation")?.id ?? ""
        for (const { value: { ref, text, pictures, seqs } } of since("utterance")) {
            const told = { ref: ref, seqs: seqs, id: id, opened: false, outcome: "said" }
            try {
                if (id === "") Object.assign(told, await opened(services.main, ecs.get("talk", "brief")!.instructions))
                await services.main.say(told.id, { text: text, pictures: pictures, ref: ref })
                id = told.id
            } catch {
                // The next one opens it again: going on with a conversation that is still open costs nothing.
                id = ""
                Object.assign(told, { id: "", outcome: signal.aborted ? "stopped" : "failed" })
            }
            ecs.set({ id: "talk", components: { delivery: told } })
        }
    },
})
