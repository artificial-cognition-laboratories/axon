import { instructions } from "./instructions"

/** Brief — who the model is here, what it can run in the agent, and what it has to read. Written once: a change to either starts the mind again. */
export default defineSystem({
    description: "who the model is here, and what it can run",
    once: true,
    writes: ["brief"],

    async run() {
        ecs.set({ id: "talk", components: { brief: { instructions: instructions({ identity: await kernel.base(), scope: kernel.scope(), knowledge: await kernel.knowledge.list() }) } } })
    },
})
