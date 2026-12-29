import { answer } from "./act/answer"

/**
 * Act — run the code the model asked for, in the agent, and tell it what came
 * of it. The kernel records the run and holds it to the policy.
 *
 * It reads `reply` only to come after `speak`: what the model said and did
 * before it asked is in the chat before the run is.
 */
export default defineSystem({
    description: "run the code the model asked for",
    on: ["request"],
    streams: ["request"],
    reads: ["reply"],
    recalls: ["conversation"],
    uses: ["main"],

    async run({ since, services, signal }) {
        for (const { value: { step, code } } of since("request")) {
            const { id } = ecs.get("talk", "conversation")!
            const result = await kernel.run(code)
            // Stopped: the model's turn is over, and nobody waits for this.
            if (signal.aborted) return
            try {
                await services.main.answer(id, { step: step, ...answer(result) })
            } catch (cause) {
                // The turn ended without waiting: the code ran, and the model never heard what came of it.
                await kernel.fault({ code: "RUN_UNHEARD", message: `The model stopped waiting for what this gave back: ${cause instanceof Error ? cause.message : String(cause)}` })
            }
        }
    },
})
