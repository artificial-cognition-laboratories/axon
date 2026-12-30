import { err } from "@arcforge/err"
import type { AxonBlueprint, AxonEventMap, AxonSpanName, EngineCapability, EngineCloud, EngineRequirements } from "@arcforge/types"
import { engineRoles, granted } from "./services"
import { buildProvider, providerPool } from "@arcforge/engines/providers"
import { Engines, gather, type AxonProvider, type Catalogue, type EnginesT, type LocalRuntime } from "@arcforge/engines/catalogue"
import { parsePin } from "@arcforge/engines"
import { Accounts } from "./accounts"

type InferenceOpts = {
    blueprint: AxonBlueprint
    cloud: EngineCloud
    /**
     * Sources the host found installed on this machine — a program that holds
     * its own conversations. In the pool without being declared, after
     * everything that was. Asking one what it offers means starting it, so it
     * is asked at boot only for a mind that converses, or one given it by name;
     * for any other it waits until someone wants to choose a model.
     */
    installed?: readonly AxonProvider[]
    /** Machine-local inference, owned by the host/daemon rather than the agent. */
    local?: LocalRuntime
    /**
     * Where to report resolution cost. Optional so an embedded host or a
     * test can resolve roles without a session.
     */
    session?: InferenceReporter
}

/** The slice of the session this needs — commit spans, nothing else. */
export type InferenceReporter = {
    span<K extends AxonSpanName, T>(
        name: K,
        start: AxonEventMap[`${K}:start`],
        run: () => Promise<T>,
        complete?: (value: T) => Omit<AxonEventMap[`${K}:complete`], "durationMs">,
    ): Promise<T>
}

/**
 * Resolve this agent's declared engine roles against what its user has.
 *
 * Runs ONCE, at the Axon() seam, before the kernel exists and long before
 * the cognet loads — because a required role that nothing can fill has to
 * stop the boot. A brain that has already started is a brain that will reach
 * for an engine which is not there, at a point where the only thing left to
 * do about it is crash mid-wake.
 *
 * Lives in core rather than ring 0 for the same reason `base()` does:
 * gathering catalogues is network work against a user's providers, and the
 * kernel must stay a syscall table with no filesystem and no fetch of its
 * own.
 *
 * Returns undefined for a cognet that declared no roles. That is every agent
 * published before this existed, and they keep dispatching through the
 * single `engine:` exactly as before — the role layer is additive, not a
 * migration every author has to perform.
 */
export async function Inference(opts: InferenceOpts): Promise<EnginesT | undefined> {
    const declared = roles(opts.blueprint).requirements

    // No roles declared: nothing to resolve and nothing worth a span. Every
    // agent published before roles existed takes this path.
    if (Object.keys(declared).length === 0) return undefined
    if (!opts.session) return (await resolveRoles(opts)).engines

    const resolved = await opts.session.span(
        "axon:inference",
        { roles: Object.keys(declared) } as never,
        () => resolveRoles(opts),
        (value: Resolved) => ({
            bound: value.engines?.resolution.bound.length ?? 0,
            providers: value.providers,
            failures: value.failures,
            cached: value.cached,
        }) as never,
    )

    return resolved.engines
}

/**
 * Every role to resolve: the engines the cognet declares, and one for each use
 * of a standard interface the machine's engines may serve — named as the use
 * is — with the routes the agent granted by name.
 *
 * Two carriers, one answer for the engines. The CLI form stamps requirements
 * onto the blueprint slot at prepare (so resolution can run without importing
 * a bundle); the live-definition form — tests, embedded hosts — has them only
 * on the definition itself.
 */
function roles(blueprint: AxonBlueprint): { requirements: EngineRequirements; pins: Record<string, string> } {
    const carried = blueprint.cognet
    const engines = carried.engines ?? ("definition" in carried ? carried.definition.engines : undefined) ?? {}
    const uses = carried.uses ?? {}
    const services = engineRoles(uses, granted(uses, blueprint.config.services))
    const clash = Object.keys(services.requirements).find(name => name in engines)
    if (clash) throw err("SERVICE_INVALID", { detail: `"${clash}" is both an engine role and a use — name one of them something else`, context: { use: clash } })
    // What the agent's own providers need of the machine, each as `<provider>/<engine>`. Optional to the
    // resolver: a provider nothing grants needs nothing, and Grants refuses one that is granted without them.
    const provided = Object.fromEntries((blueprint.serviceProviders ?? []).flatMap(provider =>
        Object.entries(provider.engines).map(([name, requirement]) => [`${provider.name}/${name}`, { ...requirement, optional: true }])))
    return { requirements: { ...engines, ...services.requirements, ...provided }, pins: services.pins }
}

/**
 * What resolution produced, plus what it cost to produce.
 *
 * The counts ride on the return value rather than module state because a
 * fleet boots several agents in ONE process: anything held outside the call
 * would be read by whichever boot finished last, and a trace that reports
 * another agent's provider count is worse than one that reports none.
 */
type Resolved = {
    engines: EnginesT | undefined
    providers: number
    failures: number
    /** Whether the hosted catalogue was served without touching the wire. */
    cached: boolean
}

async function resolveRoles(opts: InferenceOpts): Promise<Resolved> {
    // Two carriers, one answer. The CLI form stamps requirements onto the
    // blueprint slot at prepare (so resolution can run without importing a
    // bundle); the live-definition form — tests, embedded hosts — has them
    // only on the definition itself. Reading both keeps a test cognet and a
    // published one on the same path, which is the whole point of the
    // definition escape hatch existing.
    const { requirements, pins } = roles(opts.blueprint)

    if (Object.keys(requirements).length === 0) {
        return { engines: undefined, providers: 0, failures: 0, cached: false }
    }

    const accounts = Accounts({ connections: opts.cloud.user.vault.connections, auth: opts.cloud.user.auth, profile: opts.blueprint.profileProviders })
    const account = await accounts.list()
    const pool = [...providerPool(opts.blueprint.profileProviders, opts.blueprint.config.providers, account)]

    // Found, not asked for — so a run that must reach no network leaves them out, where one declared is refused.
    const found = process.env.AXON_NO_NETWORK_INFERENCE !== "true" ? opts.installed ?? [] : []
    const converses = Object.values(requirements).some(requirement => requirement.type === "converse")
    const named = new Set([opts.blueprint.config.model, ...Object.values(pins)].map(pin => parsePin(pin)?.provider))
    const wanted = (name: string): boolean => converses || named.has(name)

    const providers = new Map<string, AxonProvider>()

    for (const declared of pool) {
        providers.set(declared.provider, buildProvider(declared, {
            cloud: opts.cloud,
            env: opts.blueprint.env,
            ...(opts.local ? { local: opts.local } : {}),
            ...(opts.installed ? { installed: opts.installed } : {}),
        }))
    }
    const unasked = found.filter(one => !providers.has(one.name) && !wanted(one.name)).map(one => one.name)
    for (const one of found) if (!providers.has(one.name)) providers.set(one.name, one)

    const gathered = await gatherTraced([...providers.values()].filter(one => !unasked.includes(one.name)), opts.session)
    const catalogue = gathered.catalogue

    const engines = Engines({
        requirements,
        capabilities: catalogue.capabilities,
        providers,
        // The agent's declared cortex choice. A preference on the primary
        // role, never a constraint — see AxonConfig.model.
        ...(opts.blueprint.config.model !== undefined ? { model: opts.blueprint.config.model } : {}),
        // What the agent granted its uses by name — not preferences: see resolveEngines.
        granted: pins,
        unasked: unasked,
    })

    // A required role with nothing to fill it stops here, naming what was
    // missing AND which sources could not answer — a user whose Ollama is
    // down needs to see that, not "no engine matched", which would send them
    // editing a config that is already correct.
    if (engines.resolution.missing.length > 0) {
        const unmet = engines.resolution.missing
            .map(entry => `  ${entry.role}: ${entry.reasons[0] ?? "no candidate in any declared provider"}`)
            .join("\n")
        const failed = catalogue.failures
            .map(failure => `  ${failure.provider}: ${failure.message}`)
            .join("\n")

        throw err("ENGINE_REQUIREMENTS_UNMET", {
            detail: `this cognet needs engines nothing available can supply:\n${unmet}`
                + (failed ? `\n\nproviders that could not answer:\n${failed}` : ""),
        })
    }

    // A pin the pool could not honour is a WARNING, not a failure: the agent
    // runs on what ranking chose and is fully usable. But it must be visible —
    // a user who picked a model and silently got another one has no way to
    // tell the picker worked at all. err() emits to the session's error
    // channel, which is what the TUI renders.
    const unhonoured = engines.resolution.unhonoured
    if (unhonoured) {
        const bound = engines.resolution.bound.find(entry => entry.requirement.primary)
            ?? engines.resolution.bound[0]

        err("ENGINE_PIN_UNAVAILABLE", {
            detail: `"${unhonoured.pin}" — ${unhonoured.reason}.`
                + (bound ? ` Running on ${bound.capability.provider}:${bound.capability.id} instead.` : ""),
            context: {
                pin: unhonoured.pin,
                ...(bound ? { using: `${bound.capability.provider}:${bound.capability.id}` } : {}),
            },
        })
    }

    return {
        engines: engines,
        providers: providers.size,
        failures: catalogue.failures.length,
        cached: gathered.cached,
    }
}


/**
 * gather(), with one span per provider.
 *
 * Providers answer CONCURRENTLY, which is the one case the envelope's
 * bracket-matching cannot recover nesting for — so these carry an explicit
 * spanId, exactly as engine calls do. Without them a slow boot says only
 * "inference took 300ms"; with them it says which source was slow, which is
 * the difference between a diagnosis and a shrug.
 *
 * Failures stay DATA, as gather() defines them: a provider that could not
 * answer closes its own span as :failed and the catalogue is still returned.
 */
async function gatherTraced(
    providers: readonly AxonProvider[],
    session?: InferenceReporter,
): Promise<{ catalogue: Catalogue; cached: boolean }> {
    if (!session) {
        const catalogue = await gather(providers)
        return { catalogue, cached: false }
    }

    const catalogue = await gather(providers.map(provider => ({
        ...provider,
        catalogue: () => {
            const spanId = crypto.randomUUID()
            return session.span(
                "axon:inference:provider",
                { provider: provider.name, spanId: spanId },
                async () => {
                    const [result] = await Promise.allSettled([provider.catalogue()])
                    if (!result) throw new Error("The provider catalogue observation returned no outcome")
                    return result
                },
                result => ({
                    provider: provider.name, spanId: spanId,
                    capabilities: result.status === "fulfilled" ? result.value.length : 0,
                    cached: result.status === "fulfilled" && catalogueWasCached(provider),
                    ...(result.status === "rejected" ? { failure: { message: result.reason instanceof Error ? result.reason.message : String(result.reason) } } : {}),
                }),
            ).then(result => {
                // Discovery failures remain catalogue data; a missing required
                // binding is the boundary that turns them into an agent error.
                if (result.status === "rejected") throw result.reason
                return result.value
            })
        },
    })))

    return { catalogue, cached: providers.every(catalogueWasCached) }
}

/**
 * Did this provider answer from its own cache rather than the wire?
 *
 * Providers that cache expose `cachedAt` — a timestamp set when the last
 * answer was served from disk and cleared when it came from the network.
 * A provider that does not cache (Ollama: a localhost call cheaper than the
 * disk read that would cache it) never reports true, which is the honest
 * answer rather than a flattering one.
 */
function catalogueWasCached(provider: AxonProvider): boolean {
    return (provider as AxonProvider & { cachedAt?: number }).cachedAt !== undefined
}
