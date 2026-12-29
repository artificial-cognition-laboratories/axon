import { worked } from "./work/worked"

/** Work — what the model is doing with its own tools, and the code it asks the agent to run. */
export default defineSystem({
    description: "what the model is doing with its own tools",
    streams: ["batch"],
    recalls: ["work"],
    writes: ["work", "request"],

    run({ since }) {
        const batches = since("batch").map(one => one.value)
        for (const { step, text } of batches.flatMap(batch => batch.happened.filter(one => one.kind === "run"))) {
            ecs.set({ id: "talk", components: { request: { step: step!, code: text! } } })
        }
        ecs.set({ id: "talk", components: { work: worked(ecs.get("talk", "work"), batches) } })
    },
})
