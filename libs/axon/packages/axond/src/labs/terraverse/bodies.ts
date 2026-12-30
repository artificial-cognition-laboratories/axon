import { randomBytes, randomUUID } from "node:crypto"
import { err } from "@arcforge/err"
import { alive } from "../processes"
import type { BodyInfo, Embodiment, Lease, LeaseInput } from "../types"
import type { ServedT } from "./served"

export type BodiesOpts = {
    /** The one world these bodies are in. Made with it, and gone with it. */
    world: ServedT
    /** What the lab calls that world. */
    name: string
    /** Something a person should know: a body released, a lease swept. */
    notice: (text: string) => void
}

/** Terraverse has one body: a player. Asking for none asks for it. */
const PLAYER = "player"

/** A body placed in the running world, as the lab keeps it. */
type Placement = {
    /** Its placement's name in the world — the identity it was leased as, or `<body>-<n>` when a person put it there. */
    name: string
    /** Which body it is: `player`. */
    model: string
    bridge: string
    lease: Lease | null
    startedAt: string
}

/**
 * Bodies — what is placed in ONE running world, and who wears what.
 *
 * One of these per world the lab serves: a lab runs several beside each
 * other, and a body belongs to exactly one of them. The lab fans its own
 * body verbs across them.
 *
 * A body is placed when it is leased, and taken out when it is released — or
 * when its agent's process is gone. The world keeps its own warm bodies; the
 * lab only asks for one and hands it on. A body a person places
 * is worn by whoever connects first; a leased one only by its lease's token,
 * which the world checks itself.
 */
export function Bodies(opts: BodiesOpts) {
    const placed = new Map<string, Placement>()
    /** Placements a mind is wearing, as the world last said. */
    let worn = new Set<string>()
    let added = 0

    async function place(world: ServedT, input: { body: string; name: string; token?: string; fit?: LeaseInput["fit"] }): Promise<string> {
        const answer = await world.ask({ type: "place", body: input.body, name: input.name, ...(input.token ? { token: input.token } : {}), ...(input.fit === undefined ? {} : { fit: input.fit }) })
        const fields = typeof answer === "object" && answer !== null ? Object.fromEntries(Object.entries(answer)) : {}
        if (typeof fields.bridge !== "string") throw err("WORLD_REFUSED", { detail: `the world placed ${input.name} but said no bridge: ${JSON.stringify(answer)}` })
        return fields.bridge
    }

    function leases(): Lease[] {
        return [...placed.values()].flatMap(placement => (placement.lease ? [placement.lease] : []))
    }

    async function release(id: string, why: string): Promise<void> {
        const lease = leases().find(held => held.id === id)
        if (!lease) throw err("WORLD_LEASE_UNKNOWN", { detail: id })
        placed.delete(lease.body)
        opts.notice(`${lease.body} released from ${lease.agent}: ${why}`)
        if (!opts.world.ended) await opts.world.ask({ type: "remove", name: lease.body })
    }

    function info(placement: Placement): BodyInfo {
        return {
            id: placement.name,
            world: opts.name,
            state: worn.has(placement.name) ? "embodied" : "ready",
            model: placement.model,
            bridge: placement.bridge,
            client: null,
            identity: placement.lease?.identity ?? null,
            lease: placement.lease?.id ?? null,
            agent: placement.lease?.agent ?? null,
            error: null,
            // A placed body is the world's process, not one of its own: the world's pid accounts for it.
            pids: [],
            startedAt: placement.startedAt,
        }
    }

    return {
        list(): BodyInfo[] {
            return [...placed.values()].map(info)
        },

        leases: leases,

        /** A body placed for anyone to wear, beside the others. */
        async add(input?: { body?: string }): Promise<BodyInfo> {
            const world = opts.world
            const model = input?.body ?? PLAYER
            added += 1
            const name = `${model}-${added}`
            const bridge = await place(world, { body: model, name: name })
            const placement: Placement = { name: name, model: model, bridge: bridge, lease: null, startedAt: new Date().toISOString() }
            placed.set(name, placement)
            return info(placement)
        },

        /** The body the agent asked for, placed in the running world as its identity, worn only with the lease's token. */
        async lease(input: LeaseInput): Promise<Embodiment> {
            const world = opts.world
            const model = input.body ?? PLAYER
            // a player's name: 1–20 letters, digits, - and _ (terra refuses any other)
            const name = input.identity.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 20)
            const held = placed.get(name)
            if (held?.lease) throw err("WORLD_CHARACTER_LEASED", { detail: `${input.identity} is embodied by ${held.lease.agent} in ${opts.name}`, context: { identity: input.identity } })
            if (held) throw err("WORLD_CHARACTER_LEASED", { detail: `a body is already placed as ${name} in ${opts.name}`, context: { identity: input.identity } })
            const token = randomBytes(24).toString("base64url")
            const bridge = await place(world, { body: model, name: name, token: token, fit: input.fit })
            const lease: Lease = { id: randomUUID(), body: name, world: opts.name, agent: input.agent, pid: input.pid, identity: input.identity, stateDir: input.stateDir, at: new Date().toISOString() }
            placed.set(name, { name: name, model: model, bridge: bridge, lease: lease, startedAt: lease.at })
            return { lease: lease.id, body: name, world: opts.name, identity: input.identity, endpoint: bridge, token: token }
        },

        release(id: string): Promise<void> {
            return release(id, "its agent handed it back")
        },

        /** Leases of agents that are gone, released; who wears what, read again from the world. */
        async sweep(): Promise<void> {
            for (const lease of leases()) {
                if (alive(lease.pid)) continue
                await release(lease.id, `its process ${lease.pid} is gone`)
            }
            if (opts.world.ended) return
            const state = await opts.world.ask({ type: "state" })
            const fields = typeof state === "object" && state !== null ? Object.fromEntries(Object.entries(state)) : {}
            if (!Array.isArray(fields.bodies)) throw err("WORLD_REFUSED", { detail: `the world's state has no bodies: ${JSON.stringify(state)}` })
            worn = new Set(fields.bodies.flatMap(body => (typeof body === "object" && body !== null && "worn" in body && body.worn === true && "name" in body && typeof body.name === "string" ? [body.name] : [])))
        },

        /** The world is gone, and every body with it: each lease ended, saying so. */
        clear(why: string): void {
            for (const placement of placed.values()) {
                if (placement.lease) opts.notice(`${placement.name} released from ${placement.lease.agent}: ${why}`)
            }
            placed.clear()
            worn = new Set()
        },
    }
}

export type BodiesT = ReturnType<typeof Bodies>
