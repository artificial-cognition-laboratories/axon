import { stands } from "./conversation/stands"

/** Conversation — where it stands: whether the model is at work, and which messages it has finished with. */
export default defineSystem({
    description: "where the conversation stands",
    streams: ["delivery", "batch"],
    recalls: ["conversation"],
    writes: ["conversation"],

    run({ since }) {
        const before = ecs.get("talk", "conversation")
        ecs.set({ id: "talk", components: { conversation: stands(before, since("delivery").map(one => one.value), since("batch").map(one => one.value)) } })
    },
})
