import type { AxonEngineCallMade, AxonEngineTool } from "@arcforge/types"

/** The one thing a model held here can ask for: the same it is given wherever its conversation is held. */
export const RUN: AxonEngineTool = {
    name: "run",
    description: "Run TypeScript in this agent. Its functions — the ones your instructions list — are already in scope. The value of the last expression is what you get back.",
    input: { type: "object", properties: { code: { type: "string", description: "The TypeScript to run." } }, required: ["code"], additionalProperties: false },
}

/** The code a call asks to have run. One that asks for something else is answered with what was wrong, as any failure is. */
export function asked(call: AxonEngineCallMade): string {
    if (call.name !== RUN.name) return refusal(`there is no tool ${call.name}, only run`)
    try {
        const { code } = JSON.parse(call.input) as { code?: unknown }
        if (typeof code === "string" && code.trim() !== "") return code
    } catch {
        return refusal("its input was not JSON")
    }
    return refusal("it takes { code } with TypeScript in it")
}

/** Code that does nothing but say why the code asked for was not run. */
export function refusal(why: string): string {
    return `throw new Error(${JSON.stringify(`Nothing was run: ${why}.`)})`
}
