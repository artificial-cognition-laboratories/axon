import { address } from "@arcforge/body"
import { err } from "@arcforge/err"
import { LAB_IDS, type LabId, type LabT } from "../labs/types"

/** Where an agent was sent: what was asked for, and the world address (`world://…`) that came to. */
export type Place = { asked: string; world: string }

/** A world the player opened in the game is named by where players join it. */
const isOpened = (asked: string): boolean => asked.trim().toLowerCase().startsWith("terra://")

/** The address agents are given of a Terraverse world. */
export const terraverse = (name: string): string => `world://localhost/terraverse/${encodeURIComponent(name)}`

/**
 * Doors — the way into a world: made ready before an agent is sent, so a wrong address fails here,
 * saying why. A game's address (`terra://localhost:<port>`) is attached to; a lab world is started
 * if it is not up.
 */
export function Doors(opts: { /** The labs, by id: a world is made ready in the one its address names. */ labs: () => Record<LabId, LabT> }) {
    async function ready(asked: string): Promise<Place> {
        if (isOpened(asked)) {
            const world = await opts.labs().terraverse.attach({ address: asked.trim() })
            return { asked: asked.trim(), world: terraverse(world.name) }
        }
        const connection = address.parse(asked)
        const lab = LAB_IDS.find(id => id === connection.lab)
        if (!lab) throw err("WORLD_ADDRESS_INVALID", { detail: `${connection.lab} is not a lab here` })
        if (connection.scenario) throw err("WORLD_REFUSED", { detail: "a scenario is a run: start it with labs.<lab>.runs.start" })
        if (connection.world) await opts.labs()[lab].start({ name: connection.world, until: "empty" })
        return { asked: asked, world: address.format(connection) }
    }

    return {
        ready: ready,

        /**
         * The same world again, for an agent taken up after it left. One the player opened is only
         * gone back to while it's open: opening it is theirs to do.
         */
        async again(place: Place): Promise<Place> {
            if (!isOpened(place.asked)) return ready(place.asked)
            const name = address.parse(place.world).world ?? place.world
            const closed = (cause?: unknown) => err("WORLD_NOT_RUNNING", {
                detail: `${name} is closed. Open it in the game to carry on with this agent there`,
                context: { world: name },
                ...(cause === undefined ? {} : { cause: cause }),
            })
            const { running } = await opts.labs().terraverse.state()
            if (running.some(world => world.name === name && world.state === "running")) return place
            const found = await ready(place.asked).catch((cause: unknown) => { throw closed(cause) })
            // Another world is open there now.
            if (found.world !== place.world) throw closed()
            return found
        },
    }
}

export type DoorsT = ReturnType<typeof Doors>
