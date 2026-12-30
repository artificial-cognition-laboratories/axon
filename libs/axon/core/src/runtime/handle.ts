import { createRequire } from "node:module"
import { err } from "@arcforge/err"
import type { AxonCloudClient } from "@arcforge/cloud"
import { foldChunks, type AxonBlueprint, type AxonOutputEvent, type AxonRequestInput, type AxonResult, type AxonToolNamespaces } from "@arcforge/types"
import { Inject, type AxonBusT, type AxonHooksT } from "../platform"
import { Prompt } from "./source/render"
import { Scripts } from "./source/scripts"
import { Connections } from "./connect"
import { AxonKernelT } from "@arcforge/kernel"
import type { Output as OutputFactory } from "@arcforge/air/output"
import type { AxonSessionT } from "@arcforge/session"

type AxonHandleOpts = {
    cloud: AxonCloudClient
    hooks: AxonHooksT
    blueprint: AxonBlueprint
    kernel: AxonKernelT
    session: AxonSessionT
    inject: ReturnType<typeof Inject>
    /** Backs `on()` — every committed entry is announced here. */
    bus: AxonBusT
    /**
     * The tools loaded in THIS process, when the agent runs in its own box.
     *
     * A thunk, not a value: a hot reload rebuilds the loaded set, and a
     * captured map would keep serving the tool the author just deleted.
     */
    loaded?: () => Record<string, unknown>
    /**
     * The same tools, addressed by namespace — backs `axon.tools.*`.
     *
     * A thunk for the same reason `loaded` is one, and built from the loaded
     * set's own namespaces rather than re-derived from the flat globals: that
     * re-derivation is what once turned a module exporting one object into
     * `{ fs: { fs: {...} } }` (see inject.ts).
     */
    namespaced?: () => AxonToolNamespaces
    /**
     * Rebuild the loaded tool set for a hot reload.
     *
     * The thunks above serve whatever is loaded NOW; this is what makes "now"
     * change. Without it `update()` re-projected both surfaces off a set that
     * could never differ from the one Axon() installed at boot.
     */
    reload?: (tools: AxonBlueprint["tools"]) => Promise<void>
}

/**
 * Invoke — the handle's two invocation verbs.
 *
 * Owns the whole translation between the public shape and the kernel's:
 * the public surface takes a prompt (or a bare string), the kernel takes
 * content, and `request` additionally folds the wake's entries into the
 * single `text` a caller expects. Split out so AxonHandle below stays pure
 * composition — it wires organs together and exposes a shape, it does not
 * reshape payloads.
 */
function Invoke(opts: { kernel: AxonKernelT }) {
    const { kernel } = opts

    /*
     * The typechecker behind `output`. Built once and reused: it holds a warm
     * TypeScript program, so the per-request cost is an incremental check
     * rather than a compiler spin-up.
     *
     * Reached through a lazy `require` rather than a static import, because
     * `@arcforge/air/output` pulls the 17MB TypeScript compiler and this
     * module is on the boot path of every CLI command and the TUI. A static
     * import here meant `axon --version` loaded a typechecker.
     *
     * Synchronous by necessity: `toKernelInput` compiles an output type inline
     * so an invalid one throws at the caller's own line. `typescript` and this
     * package are both CJS-resolvable, so `require` defers the cost without
     * making the surface async.
     */
    let output: ReturnType<typeof OutputFactory> | null = null

    function typechecker(): ReturnType<typeof OutputFactory> {
        if (!output) {
            const { Output } = createRequire(import.meta.url)("@arcforge/air/output") as {
                Output: typeof OutputFactory
            }
            output = Output({ scope: () => kernel.scope() })
        }
        return output
    }

    /**
     * The public surface takes a prompt; the kernel takes content.
     *
     * An `output` type is compiled HERE, synchronously, before anything is
     * scheduled — so an invalid type throws at the caller's own line with a
     * real TypeScript message, rather than costing a model call and
     * surfacing as a confusing repair loop.
     */
    function toKernelInput(input: AxonRequestInput | string) {
        const normalized = typeof input === "string" ? { prompt: input } : input
        // The surface travels with the message whether or not a shape was
        // asked for — it is the reply's address, not part of the contract.
        const channel = normalized.channel === undefined ? {} : { channel: normalized.channel }
        if (!normalized.output) return { content: normalized.prompt, stimuli: normalized.stimuli, ...channel }

        const compiled = typechecker().compile(normalized.output)
        return {
            content: normalized.prompt,
            stimuli: normalized.stimuli,
            ...channel,
            output: { declaration: compiled.declaration, check: compiled.check },
            ...(normalized.retries === undefined ? {} : { retries: normalized.retries }),
        }
    }

    return {
        /**
         * Run to completion. `text` is every text output the wake produced,
         * chunk-folded and joined — the one-line answer a caller usually
         * wants — with the full entry list alongside it for anyone who needs
         * the causal detail. Asked for as a type, `text` is the value, as JSON.
         */
        async request(input: AxonRequestInput | string): Promise<AxonResult> {
            const asked = toKernelInput(input)
            const { entries } = await kernel.request(asked)
            // Asked for as a type, the answer is the value and nothing said around it.
            if ("output" in asked) {
                const given = entries.findLast(e => e.type === "cognet:output:text" && (e.data as { format?: string }).format === "json")
                if (!given) throw err("OUTPUT_UNSATISFIED", { detail: "the request ended without its value in the log" })
                return { text: (given.data as { content: string }).content, entries: entries }
            }
            const text = foldChunks(entries)
                .filter(e => e.type === "cognet:output:text")
                .map(e => (e.data as { content: string }).content)
                .join("\n")
            return { text, entries }
        },

        /** The same invocation, as a live entry stream plus an interrupt handle. */
        stream(input: AxonRequestInput | string) {
            return kernel.stream(toKernelInput(input))
        },
    }
}

/**
 * Composes the runtime-facing handle — the `axon` global agent code sees.
 *
 * Pure composition: builds each organ (prompt, scripts, tools, invoke) and
 * exposes one coherent shape over them. Anything with logic of its own lives
 * in the organ that owns it, never here.
 *
 * Must satisfy the AxonHandle contract in @arcforge/types — that contract is
 * the public API surface; anything extra here is core-internal. No thread
 * concept: one Axon() instance is always exactly one continuous stream.
 */
export function AxonHandle(opts: AxonHandleOpts) {
    const kernel = opts.kernel
    const session = opts.session

    const prompt = Prompt({
        blueprint: opts.blueprint,
    })

    const scripts = Scripts({
        blueprint: opts.blueprint,
        inject: opts.inject,
        session: session,
    })


    const invoke = Invoke({ kernel })
    const connections = Connections({ kernel: kernel, bus: opts.bus })

    const handle = {
        // Getter, not a snapshot: a reload can unload the brain at any time,
        // and a consumer holding the handle must see the current answer.
        get ready() { return kernel.ready },

        prompt: prompt.render,

        /**
         * `axon.tools.<namespace>.<fn>()` — the explicit tool surface.
         *
         * An ESCAPE HATCH, not the primary path. Model-emitted code and the
         * author's own code call tools flat (`add(1, 2)`), exactly as the
         * model's <scope> block and the generated `.agent/tool-globals.d.ts`
         * declare them. This surface is for the cases a bare name cannot
         * serve:
         *
         *   - the name is already taken. A tool exporting `fetch` never
         *     replaces the host builtin, so this is where it lives.
         *   - the caller wants to be explicit about WHICH tool it means —
         *     host-side code, a route, a hook, a prompt's `<script setup>`.
         *
         * A GETTER over a thunk, never a snapshot: a hot reload replaces the
         * loaded set, and a map projected once at construction meant a script
         * calling a newly added tool got `undefined` while the model could
         * already call it, and a deleted tool stayed callable until restart.
         *
         * The functions here are the SAME mediated ones the globals expose —
         * one loader, one wrapper — so policy, tracing and escalation cannot
         * drift between the two surfaces. A tool declared in the blueprint but
         * never loaded is absent here, so calling it throws rather than
         * silently doing nothing.
         */
        get tools() { return opts.namespaced?.() ?? {} },

        /**
         * Installed modules and their validated options.
         *
         * Reads `opts.blueprint` rather than a captured snapshot for the
         * same reason `ready` is a getter: a hot reload replaces the
         * blueprint, and a module plugin re-running after one must see the
         * options the agent has NOW, not the ones it booted with.
         */
        modules: {
            list(): string[] {
                return opts.blueprint.modules.map(module => module.name)
            },

            all<T extends Record<string, unknown> = Record<string, unknown>>(name: string): T[] {
                const instances = opts.blueprint.modules.filter(entry => entry.name === name)
                if (instances.length === 0) {
                    throw err("MODULE_NOT_INSTALLED", {
                        detail: `no module named "${name}" is installed on this agent`,
                        context: { name, installed: opts.blueprint.modules.map(m => m.name) },
                    })
                }
                return instances.map(module => (module.options ?? {}) as T)
            },

            options<T extends Record<string, unknown> = Record<string, unknown>>(name: string): T {
                const module = opts.blueprint.modules.find(entry => entry.name === name)
                if (!module) {
                    // Loud, not empty. A plugin asking for a module that is
                    // not installed is asking under the wrong name, and
                    // returning {} would hand it every default silently —
                    // a sensor that opens the wrong device and says nothing.
                    throw err("MODULE_NOT_INSTALLED", {
                        detail: `no module named "${name}" is installed on this agent`,
                        context: { name, installed: opts.blueprint.modules.map(m => m.name) },
                    })
                }
                return (module.options ?? {}) as T
            },
        },

        prompts: {
            list: prompt.list,

            /**
             * Render a prompt this agent does not declare, from an entry the
             * host scanned elsewhere — a cached registry prompt.
             *
             * The scope is still this agent's (`axon`, its own env), which is
             * why this has to run here rather than host-side. Sits under
             * `prompts` beside `list` rather than alongside the bare
             * `prompt(name)` verb: that one is the agent's own library, this
             * one takes an entry the caller already resolved.
             */
            renderEntry: prompt.renderEntry,
        },

        request: invoke.request,

        stream: invoke.stream,

        connect: connections.open,

        /**
         * The sense door. Delegates straight to the session's ingest, which
         * commits the stimulus and queues it for the next wake — the buffer's
         * one drainer is the scheduler, so a stimulus is delivered exactly
         * once and then gone.
         *
         * This is the "future AxonHandle surface" session.stimuli.ingest was
         * written for; the machinery predates the verb.
         */
        stim: session.stimuli.ingest,

        /** Where a producer keeps the bytes its stimulus refers to. */
        media: session.media,

        /** The body this agent wears — told by what connects it to one, kept by the kernel, read by the cognet. */
        body: opts.kernel.body,

        /**
         * Observe what the brain emits — the counterpart to stim().
         *
         * Subscribes to the BUS rather than to the commit pipeline. Delivery
         * and durability are separate questions: an output that is one day
         * transient (a 24kHz speech stream is the same firehose problem as a
         * microphone, in reverse) must still reach the body, and wiring this
         * to the commit would silently couple the two.
         */
        on<K extends keyof AxonOutputEvent>(
            type: K,
            handler: (data: AxonOutputEvent[K]) => void | Promise<void>,
        ): () => void {
            // onAny + filter rather than on(type). Entries are FORWARDED onto
            // the bus (bus.forward) rather than declared in AxonEventMap, so
            // there is no typed channel to subscribe to — the same reason the
            // WebSocket relay reads them this way. The type parameter is the
            // contract with the caller; the filter is what enforces it.
            return opts.bus.onAny(async (event: string, payload: unknown) => {
                if (event !== type) return

                // The bus carries whole envelopes; a handler wants the fact,
                // not the correlation metadata around it.
                const data = (payload as { data?: unknown })?.data ?? payload
                await handler(data as AxonOutputEvent[K])
            })
        },

        // No tick() here. The body emits stimuli and never decides when the
        // brain looks at them: how fast frames arrive is a property of a
        // sensor, how often it is worth thinking about them is a property of
        // a mind. The brain's own host drives kernel.wake() at its `mode.hz`.
        //
        // This also makes bodies swappable — one that drove a specific brain
        // had to be rewritten whenever the brain changed — and it is the only
        // answer that survives composition, where two sensors at different
        // rates have no claim to being "the" tick.

        scripts: scripts,

        // Getter, not a snapshot: update() swaps the map, and a consumer

        async update(blueprint: AxonBlueprint) {
            await kernel.update(blueprint)
            // Rebuild the loaded set FIRST. Both surfaces below read through
            // thunks, so re-projecting them off a scope that was still the
            // boot-time one left a deleted tool callable and an added one
            // unreachable until restart — the set was installed once by Axon()
            // and nothing rebuilt it.
            await opts.reload?.(blueprint.tools)
            // Re-project the tool map from the blueprint that just went live,
            // so this handle and the capsule always agree on what exists.
            // …and re-bind the host-side tool globals off the new map, so a
            // script sees the same set. Inject owns every globalThis write;
            // this asks it to redo them rather than reaching for the global
            // itself.
            opts.inject.runtime(handle as never, blueprint, opts.loaded)
        },

        // expose lifecycle hooks — one call point, awaited in order, runtime-fired
        hooks: {
            hook: opts.hooks.hook,
            removeHook: opts.hooks.removeHook,
        },

        /**
         * Session identity and logs, read-only. Getters rather than a snapshot:
         * the underlying arrays are live and a consumer reading `entries` must
         * see the current state, not whatever existed when the handle was built.
         */
        session: {
            get id() { return session.id },
            get entries() { return session.entries },
            get log() { return session.log },
            get kernelLog() { return session.kernelLog },
            get kernelFloor() { return session.kernelFloor },
        },
    }

    return handle
}
