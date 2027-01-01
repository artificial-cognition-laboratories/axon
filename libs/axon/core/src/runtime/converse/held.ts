import { resolve } from "node:path"
import { err } from "@arcforge/err"
import type { EnginesT } from "@arcforge/engines/catalogue"
import type { AxonBlueprint, AxonConverseDriver, ConverseHost, EngineBinding } from "@arcforge/types"
import { Conversations, type ConversationsT } from "./conversations"
import { Loop } from "./loop"
import type { OversightT } from "./oversight"

type HeldOpts = {
    engines: EnginesT
    /** The use, which is the role its model is bound to. */
    role: string
    blueprint: AxonBlueprint
    /** What a model may do here, and the record of it. Absent: nothing, and none. */
    oversight?: OversightT
}

/**
 * Held — the conversations one use of `converse@1` has, with whatever model
 * is bound to it: a program that holds its own side, or any model that writes
 * text, whose side is then held here. The same wherever an agent's engines
 * are, in its own process or the supervisor's.
 */
export function Held(opts: HeldOpts): ConversationsT {
    const { oversight, role } = opts
    /** Drivers made here, by what they were made around: the same model is the same driver, or every turn would look like a change of model. */
    const loops = new WeakMap<object, AxonConverseDriver>()

    function driver(): AxonConverseDriver {
        const { driver: bound, binding } = opts.engines.get(role)
        if (bound.kind === "converse") return bound
        if (bound.kind !== undefined && bound.kind !== "generate") throw err("SERVICE_FAILED", { detail: `${role} is bound to a ${bound.kind} engine, which cannot hold a conversation` })
        const made = loops.get(bound) ?? around(bound, binding)
        loops.set(bound, made)
        return made
    }

    return Conversations({
        driver: driver,
        host: thinking(opts.blueprint.cognet.uses?.[role]?.tools ?? true, oversight?.host ?? NOBODY),
        folder: resolve(opts.blueprint.paths.root, opts.blueprint.paths.data, "conversations"),
        watch: brief => oversight?.watch(brief, () => {
            const { capability } = opts.engines.get(role).binding
            return { provider: capability.provider, model: capability.id }
        }) ?? (() => {}),
        lost: id => oversight?.lost(id),
        // With nobody keeping a record, raised as nothing else here is caught: the writes after it still go on.
        failed: error => oversight ? oversight.failed(error) : queueMicrotask(() => { throw error }),
    })
}

function around(engine: Parameters<typeof Loop>[0]["engine"], { capability }: EngineBinding): AxonConverseDriver {
    return Loop({ engine: engine, sees: capability.in.includes("image"), ...(capability.context !== undefined ? { window: capability.context } : {}) })
}

/** The machine, as a mind that wants only its model's thinking has it: no tools, whatever the policy says. */
function thinking(tools: boolean, host: ConverseHost): ConverseHost {
    if (tools) return host
    return {
        ...host,
        tools: false,
        allow: async () => ({ allow: false, reason: "This agent's mind has your own tools turned off. Run code in the agent instead." }),
    }
}

/** Nobody to answer for what a model does: it may talk, and take no step. */
const NOBODY: ConverseHost = {
    cwd: process.cwd(),
    tools: false,
    effort: () => null,
    allow: async () => ({ allow: false, reason: "Nothing here can decide whether this is allowed." }),
}
