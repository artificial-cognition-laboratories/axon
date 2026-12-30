import type { ConversationsT } from "../conversations/index"
import type { DoorsT } from "./doors"

export type EmbarkOpts = {
    doors: Pick<DoorsT, "ready">
    conversations: Pick<ConversationsT, "send">
}

/** An agent on its way into a world, as a caller of the daemon is told. */
export type Embarked = {
    /** Its session: what `agents.stop` takes. */
    session: string
    /** The agent's name, as its project declares it. */
    name: string
    /** The world address it was given (`world://localhost/<lab>/<world>`). */
    world: string
}

/**
 * Embark — an agent sent into a world, owned by the daemon: what a surface that is not a
 * terminal asks for (the game's agents list, sprint 127), where `axon <ref> -c` runs one in the
 * person's own. The world is made ready first, then the agent boots with its address, and leases
 * its body itself, as it does under `-c`. It is held like any other conversation, so it can be
 * spoken to from anywhere, and it stays for as long as its world does.
 */
export function Embark(opts: EmbarkOpts) {
    return {
        /** `agent` (a path, a profile name, `@scope/name`) put in the world at `world`. */
        async run(input: { agent: string; world: string }): Promise<Embarked> {
            const place = await opts.doors.ready(input.world)
            const { session, name } = await opts.conversations.send({ agent: input.agent, place: place })
            return { session: session, name: name, world: place.world }
        },
    }
}

export type EmbarkT = ReturnType<typeof Embark>
