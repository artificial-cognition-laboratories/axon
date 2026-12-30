import { err } from "@arcforge/err"
import type { ProcessesT } from "../processes"
import type { OpenWorld, RunningWorld, WorldInfo } from "../types"
import { Bodies, type BodiesT } from "./bodies"
import { addressPort, Served, type ServedT } from "./served"
import type { ServersT } from "./servers"
import type { TerraT } from "./terra"

export type WorldsOpts = {
    terra: TerraT
    servers: ServersT
    processes: ProcessesT
    /** Something a person should know, said against the world it happened in. */
    notice: (world: string, text: string) => void
    /** A world is gone: stopped from here, or ended on its own. */
    ended: (world: string) => void
}

/** How long a world started for whoever is going in stays up with nobody in it. */
const EMPTY_S = 5 * 60
/** How often each running world is swept: dead agents' bodies taken back, who wears what read again. */
const SWEEP_MS = 2_000

/** How long a world stays up: until it's stopped, or until nobody has been in it for a while. */
export type Until = "stopped" | "empty"

/** One world of the lab, running: what serves it, where it came from, and the bodies in it. */
type Running = {
    served: ServedT
    /** Its folder, in the player's profile; empty for an attached world terra doesn't list. */
    path: string
    /** Running before the lab came to it: stopping lets it go. */
    attached: boolean
    bodies: BodiesT
    sweeping: ReturnType<typeof setInterval>
}

/**
 * Worlds — every world this lab is serving, beside each other.
 *
 * One world per name, each its own `terra serve --world-contract` process
 * with its own bodies and its own sweep. Asking for a world already
 * running gives that one back untouched — which is how a second agent joins
 * the world a first is already in, rather than restarting it underneath.
 *
 * Callers never hold a `Running`: they name a world and this dispatches.
 */
export function Worlds(opts: WorldsOpts) {
    const running = new Map<string, Running>()
    /** Named while its process is being spawned, so a second start waits rather than making two. */
    const starting = new Map<string, Promise<RunningWorld>>()
    let reaped = false

    /** Every world the lab has, running or not, and the ones open on this machine that it doesn't speak for. */
    async function all(): Promise<{ worlds: WorldInfo[]; open: OpenWorld[] }> {
        const { worlds, open } = await opts.servers.read()
        const ours = new Set([...running.values()].map(world => world.served.port))
        return { worlds: worlds, open: (open ?? []).filter(world => !ours.has(addressPort(world.address))) }
    }

    function describe(name: string, world: Running): RunningWorld {
        return {
            name: name,
            title: world.served.ready.world,
            path: world.path,
            state: "running",
            host: "127.0.0.1",
            port: world.served.port,
            // Bodies are leased with tokens of their own; the world has no password.
            password: "",
            players: world.bodies.list().filter(body => body.state === "embodied").map(body => body.identity ?? body.id),
            pid: world.served.pid,
            startedAt: world.served.startedAt,
            // watched by joining it from the game (`view`, a terra:// address), not by a viewer here
            observers: [],
            attached: world.attached,
        }
    }

    async function serve(name: string, until: Until): Promise<RunningWorld> {
        if (!reaped) {
            const killed = opts.processes.reap()
            if (killed.length > 0) opts.notice(name, `reaped worlds an earlier daemon left behind: ${killed.join(", ")}`)
            reaped = true
        }
        const { worlds, open } = await opts.servers.read()
        const found = worlds.find(world => world.name === name)
        if (!found) throw err("WORLD_NOT_FOUND", { detail: `there's no world ${name} in the player's Play list — \`terra worlds\` lists them` })
        // Open already, in the game or from a terminal: gone into there, since a world is only ever open once.
        const elsewhere = open?.find(world => world.path === found.path)
        if (elsewhere) return attach(elsewhere.address)
        const served = await Served({
            processes: opts.processes,
            terra: opts.terra.path(),
            name: name,
            // A terra that doesn't say what's open is from before it could close one: that world stays up.
            how: { world: name, ...(until === "empty" && open ? { closeWhenEmpty: EMPTY_S } : {}) },
            heard: said => opts.notice(name, said.text),
        })
        return keep(name, served, { path: found.path, attached: false })
    }

    /**
     * A world already running here, by its address: spoken for under its name in the Play list, so
     * it's the same world however it was asked for, or the name it says it has when it isn't there.
     */
    async function attach(address: string): Promise<RunningWorld> {
        const served = await Served({
            processes: opts.processes,
            terra: opts.terra.path(),
            name: address,
            how: { address: address },
            heard: said => opts.notice(address, said.text),
        })
        const { worlds, open } = await opts.servers.read().catch(async (cause: unknown) => { await served.close(); throw cause })
        const path = open?.find(world => addressPort(world.address) === served.port)?.path
        const listed = worlds.find(world => world.path === path)
        const name = listed?.name ?? served.ready.world
        if (running.has(name)) {
            await served.close()
            throw err("WORLD_ALREADY_RUNNING", { detail: `the lab already has a world called ${name}; the one at ${address} can't be attached beside it` })
        }
        return keep(name, served, { path: listed?.path ?? "", attached: true })
    }

    /** A world now running, kept: its bodies, and the sweep that tends them. */
    function keep(name: string, served: ServedT, how: { path: string; attached: boolean }): RunningWorld {
        const bodies = Bodies({ world: served, name: name, notice: text => opts.notice(name, text) })
        const sweeping = setInterval(() => {
            bodies.sweep().catch(cause => opts.notice(name, `sweeping ${name}: ${cause instanceof Error ? cause.message : String(cause)}`))
            if (served.ended && running.get(name)?.served === served) {
                opts.notice(name, `${name} ended on its own: ${served.ended}`)
                void stop(name)
            }
        }, SWEEP_MS)
        const world: Running = { served: served, path: how.path, attached: how.attached, bodies: bodies, sweeping: sweeping }
        running.set(name, world)
        return describe(name, world)
    }

    /** One world stopped: its sweep ended, its bodies' minds told, its process closed. */
    async function stop(name: string): Promise<void> {
        const world = running.get(name)
        if (!world) return
        running.delete(name)
        clearInterval(world.sweeping)
        world.bodies.clear(`${name} stopped`)
        opts.ended(name)
        await world.served.close()
    }

    return {
        all: all,

        /** The worlds running now, and the ones still starting, as a person sees them. */
        state(): RunningWorld[] {
            const live = [...running.entries()].map(([name, world]) => describe(name, world))
            const pending: RunningWorld[] = [...starting.keys()]
                .filter(name => !running.has(name))
                .map(name => ({ name: name, path: "", state: "starting", host: "127.0.0.1", port: 0, password: "", players: [], pid: null, startedAt: new Date().toISOString(), observers: [], attached: false }))
            return [...live, ...pending]
        },

        /**
         * `name` served, beside whatever else is. Already running: that one,
         * untouched. Already starting: the same start, awaited — two agents
         * naming one world boot it once. `until`: whether it closes once everyone has left it.
         */
        async start(name: string, until: Until): Promise<RunningWorld> {
            const held = running.get(name)
            if (held) return describe(name, held)
            const pending = starting.get(name)
            if (pending) return await pending
            const begun = serve(name, until).finally(() => starting.delete(name))
            starting.set(name, begun)
            return await begun
        },

        /**
         * The world at `address` (terra://localhost:<port>) spoken for. One the lab already has
         * on that port, served or attached: that one, untouched. Attaching twice at once attaches once.
         */
        async attach(address: string): Promise<RunningWorld> {
            const port = addressPort(address)
            const held = [...running.entries()].find(([, world]) => world.served.port === port)
            if (held) return describe(held[0], held[1])
            const pending = starting.get(address)
            if (pending) return await pending
            const begun = attach(address).finally(() => starting.delete(address))
            starting.set(address, begun)
            return await begun
        },

        stop: stop,

        /** Every world stopped — the daemon going down, or a person stopping the lab. */
        async stopAll(): Promise<void> {
            await Promise.all([...running.keys()].map(stop))
        },

        /** The bodies of one world, named. A world that is not running is said so here, once, for every verb that needs one. */
        bodies(name: string): BodiesT {
            const world = running.get(name)
            if (!world) {
                throw err("WORLD_NOT_RUNNING", {
                    detail: running.size === 0
                        ? `${name} is not running — an agent's address starts it, or start it from the Worlds view`
                        : `${name} is not running; Terraverse is serving ${[...running.keys()].join(", ")}`,
                    context: { world: name },
                })
            }
            return world.bodies
        },

        /**
         * The one world running, for a caller that named none — the old
         * shorthand's meaning. None running, or several, and it refuses:
         * guessing which world an agent meant is how two agents end up in
         * different worlds believing they share one.
         */
        only(): string {
            const names = [...running.keys()]
            if (names.length === 1) return names[0]!
            if (names.length === 0) throw err("WORLD_NOT_RUNNING", { detail: "no Terraverse server is running, and this address names none to start — say which: world://localhost/terraverse/<server>" })
            throw err("WORLD_ALREADY_RUNNING", { detail: `Terraverse is serving ${names.join(", ")} — say which to join: world://localhost/terraverse/<server>` })
        },

        /** Every world's bodies, in one list, each saying which world it is in. */
        each(): Array<{ name: string; bodies: BodiesT }> {
            return [...running.entries()].map(([name, world]) => ({ name: name, bodies: world.bodies }))
        },

        /** What serves `name`, for the lab's own verbs — null when it is not running. */
        served(name: string): ServedT | null {
            return running.get(name)?.served ?? null
        },

        /** Every world's log, or one's. */
        log(name: string | null, lines: number): string[] {
            if (name) return running.get(name)?.served.log(lines) ?? []
            return [...running.values()].flatMap(world => world.served.log(lines))
        },
    }
}

export type WorldsT = ReturnType<typeof Worlds>
