import type { AxonBlueprint } from "../blueprint"
import type { KernelAbi, CognetWake } from "../kernel/abi"
import type { AxonEntryEvent } from "../session/events/entries"
import type { EngineRequirements } from "../inference"
import type { EngineEffort } from "../engine"

/**
 * A cognet definition — one cognition artifact, what defineCognet()
 * produces. Built as its own project (registry/cognets/*), bundled by the CLI, and
 * carried into the runtime on blueprint.cognet — there is NO other way to
 * load a brain. Resident for the runtime's lifetime: the kernel loads it
 * once (exec), delivers wakes, and owns the execution record around every
 * wake.
 *
 * The definition owns everything inside: grammar, context rendering,
 * strategy, its own derived state (a cache of the log, rebuildable — never
 * authoritative). It touches nothing but the ABI it receives at load().
 */
/**
 * How the scheduler decides to invoke this cognet. Part of the cognet's own
 * declared identity — never blueprint-overridable, same trust direction as
 * `abi`: a cognet built for invocation-based wakes was never written to
 * tolerate an empty-stimuli tick, so an agent author can't flip this from
 * outside.
 *
 * - "invocation" — invoked once per admitted stimulus arrival, handed the
 *   full diff accumulated since the last invocation (may be more than one
 *   stimulus if several arrived while the previous wake was running).
 * - "continuous" — invoked on its own clock, `hz` times a second, regardless
 *   of whether anything arrived; an empty diff is the ordinary steady state,
 *   not an edge case.
 * - "reactive" — alive between messages like a continuous mind, and like it
 *   never one wake at a time, but with no clock: woken when a stimulus
 *   arrives, when work it began comes back, and otherwise not at all. For a
 *   mind that hears while it thinks and has nothing to do when nobody speaks.
 *
 * `hz` is the MIND'S rate — how often it is worth thinking — never the
 * world's. How fast frames arrive is the body's, and the body only ever emits
 * stimuli. The rate lived in the kernel once (`tickMs`, read by the
 * scheduler: the runtime owning the brain's clock) and in the body once
 * (`axon.tick()`: the body deciding how often a mind thinks); both were wrong
 * for the same reason. It is declared HERE because this is the brain's own
 * config, and the cognet host drives `kernel.wake()` at it. Every slower
 * rhythm in the mind is a division of it — a system's own `rate`.
 */
export type CognetSchedule =
    | { kind: "invocation" }
    | { kind: "continuous"; hz: number }
    | { kind: "reactive" }

/**
 * When this brain can consume one input modality.
 *
 * `true` means cognition itself owns a path regardless of inference bindings.
 * An engine condition means the path is available only when that resolved role
 * actually accepts the same modality. `any` supports multi-model fallbacks
 * without exposing provider or model identity.
 */
export type CognetStimulusCondition =
    | true
    | { engine: string }
    | { any: string[] }

export type CognetStimulusSupport = Partial<Record<
    "text" | "image" | "audio" | "video" | "vector",
    CognetStimulusCondition
>>

/**
 * What cognet.config.ts declares via defineCognet() — the cognet's own
 * DECLARED shape, and nothing that is already a fact elsewhere.
 *
 * Deliberately not identity: `name` and `version` used to live here and were
 * a second copy of what the cognet's package.json already said. Two writable
 * sources for one fact drift, and they did — @axon/zero shipped as 1.0.44
 * while telling the kernel it was 0.1.2, because publish read the package and
 * the runtime read the config. Identity now has exactly one home; this file
 * declares only what the author actually decides.
 *
 * The compiled artifact composes this with resolved identity and the loop the
 * entry script registers — see CognetDefinition. Identity, declaration and
 * behavior never live in the same file.
 */
export type CognetConfig = {
    /**
     * The kernel ABI version this cognet targets — checked at load, mismatch
     * refuses loudly.
     *
     * OPTIONAL, and omitting it is the right default. A cognet is published as
     * SOURCE and compiled by the consumer against the kernel it will actually
     * run on, so "the ABI I was built against" is a fact the compile step
     * knows and the author does not. Absent, the compile stamps in the ABI it
     * compiled against — truthful by construction.
     *
     * Pin it only to make a cognet REFUSE a kernel it has not been validated
     * against. That is a deliberate assertion, and deliberate assertions go in
     * the file.
     */
    abi?: string

    /** How the scheduler invokes this cognet. */
    mode: CognetSchedule

    /** Default wake mask — overridable by the blueprint's wakeOn. Absent = wake on everything. */
    wakeOn?: Array<keyof AxonEntryEvent>

    /**
     * Input modalities this brain has an explicit cognitive path for.
     *
     * This is distinct from engine capability: a multimodel brain may accept
     * images through a fallback even when its cortex is text-only.
     */
    stimuli?: CognetStimulusSupport

    /**
     * Hard safety bound for one wake. Omitted means UNBOUNDED, which is the
     * default and the right one for most cognets.
     *
     * A ceiling cannot distinguish a runaway loop from a long job — the only
     * difference is whether the ticks accomplish anything, which a count
     * cannot see. Zero capped this at 32 and killed a run mid-verification
     * after forty clean turns of real work.
     *
     * Set it only where a wake is genuinely expected to converge in a known
     * number of steps (a classifier, a fixed pipeline), so exceeding it really
     * is a bug. For open-ended work, what bounds a wake is `<done/>`, the
     * user's interrupt, and the engine failing loudly.
     */
    maxTicksPerWake?: number

    /**
     * The inference this brain needs, by the names IT calls them.
     *
     * ```ts
     * engines: {
     *     main:    { type: "generate", in: "text", out: "text", context: 100_000 },
     *     percept: { type: "generate", in: "text", out: "text", parallel: true, optional: true },
     * }
     * ```
     *
     * The demand half of the same indirection `models:` makes for weights:
     * the key is the cognet's private vocabulary and the user never types it,
     * because a user who had to name a brain's roles would be wiring one
     * specific brain into their setup. `kernel.engine("percept")` says what
     * the engine is FOR; what fills it is decided at boot against whatever
     * providers the user declared.
     *
     * Constraints are STRUCTURAL — the things that break a brain rather than
     * slow it down. There is deliberately no way to demand a good model:
     * quality is the user's tradeoff, and a cognet that could refuse one
     * would be overruling the person whose machine it is running on.
     *
     * A required role with nothing to fill it fails at `axon prepare`, never
     * at the first tick. An optional one is the degradation path — the cognet
     * asks `kernel.engine.has(name)` and takes a cheaper route.
     */
    engines?: EngineRequirements

    /**
     * The weights this brain needs, by the names IT calls them.
     *
     * ```ts
     * models: {
     *     features: { hf: "onnx-community/dinov2-small", set: true, capability: "vision", type: "transform", in: ["image"], out: ["vector"] },
     * }
     * ```
     *
     * The supply half of the indirection `engines:` makes for inference:
     * `engines` says what a role is FOR, this says where a local provider can
     * get something to fill it. A brain that shipped a provider identity would
     * be a brain wired to one machine.
     *
     * Declaring weights is a STATIC fact about a mind, which is why the build
     * reads it textually (`readCognetModels`) rather than by evaluating the
     * config: a computed or imported specifier is deliberately not recognised.
     * Keep the literal a literal.
     *
     * Fetched at `axon prepare`, verified against `sha256` when one is pinned,
     * and stored once per hash — so two brains naming the same weights share
     * the bytes.
     */
    models?: Readonly<Record<string, ModelRef>>

    /**
     * The services this mind needs, by the names IT calls them, each bound to
     * the interface that says what it means.
     *
     * ```ts
     * uses: {
     *     main:  { interface: "chat@1", requires: { context: { min: 100_000 } } },
     *     depth: { interface: "depth-metric@1", optional: true },
     *     scene: { interface: "./interfaces/scene@1" },
     * }
     * ```
     *
     * The cognet names a contract, never a provider: the agent grants what
     * fills each use. A required use with nothing to fill it fails at prepare;
     * an optional one is unavailable, and a system asks before calling it.
     */
    uses?: Readonly<Record<string, ServiceUse>>

    /** A provider the cognet recommends for a use — offered to the agent, never required. */
    suggests?: Readonly<Record<string, string>>

    /**
     * Worker threads for systems that declare `thread: "worker"`.
     *
     * `"auto"` (the default) is two fewer than the machine's cores, at most
     * four — the main thread and the rest of the machine keep the remainder.
     * `0` runs every worker system on the main thread, in order: the same
     * results, one core. A number is that many threads.
     *
     * Results never depend on this. Systems run in parallel only where the
     * declared data says they cannot see each other, so one thread and four
     * compute the same tick.
     */
    threads?: "auto" | number
}

/**
 * Where a weight comes from.
 *
 * `"hf:owner/repo/path/to/file.onnx"` is the short form and covers almost
 * everything. The object form exists for the two things a string cannot
 * carry: a revision pin, and an expected hash.
 *
 * `sha256` is the difference between "verified" and "verified against
 * something I chose". Without it, first fetch is trust-on-first-use — the
 * bytes that arrived become the bytes that are correct forever. With it, a
 * compromised or silently-replaced upstream file fails loudly.
 */
export type ModelRef =
    | string
    | {
        /** `owner/repo` on Hugging Face. */
        hf: string
        /** Set this when Axon must materialize the complete repository directory. */
        set?: boolean
        /** Path within the repo. Required unless `set: true` requests the complete repository. */
        file?: string
        /** Git revision. Defaults to `main`. */
        rev?: string
        /** Expected content hash. Pin it and a changed upstream is an error, not a surprise. */
        sha256?: string
        /** Optional capability metadata for Axond's local provider catalogue. */
        capability?: string
        /** Engine handle shape: generate, transform, or stream. */
        type?: "generate" | "transform" | "stream"
        /** Accepted input modalities. */
        in?: string[]
        /** Produced output modalities. */
        out?: string[]
    }

/**
 * What the author declared, plus the identity the compile step resolved.
 *
 * `name`/`version`/`abi` are REQUIRED here and absent from CognetConfig: the
 * author writes none of them. Name and version come from the cognet's
 * package.json (the one identity the registry, the installer and the manifest
 * already agree on), and the ABI from the kernel the compile ran against
 * unless the config pinned one. The compile step is where the three become
 * facts; before it they are questions the author cannot answer.
 *
 * This is what the generated entry hands CognetHost — never the author's
 * cognet.config.ts on its own.
 */
export type CognetIdentity = Omit<CognetConfig, "abi" | "uses"> & {
    /** What the cognet uses, each joined to its interface as compiled — the compile step's, never the author's. */
    uses?: Readonly<Record<string, CognetUse>>

    /** Package name — from the cognet's package.json, never authored. */
    name: string

    /** Package version — from the cognet's package.json, never authored. */
    version: string

    /** The kernel ABI this artifact was compiled against, or the pinned one. */
    abi: string
}

/** A compiled cognet — identity resolved, ABI stamped, behavior attached. */
export type CognetDefinition = CognetIdentity & {

    /** exec(): receives the syscall table. Runs once, before any wake. */
    load(kernel: KernelAbi): Promise<void> | void

    /** One scheduled episode. Returns when quiescent; throws on failure. */
    wake(wake: CognetWake): Promise<void>

    /** The agent changed (hot reload) — adopt the new blueprint before the next wake. */
    update?(blueprint: AxonBlueprint): void

    /** Brain off. Nothing durable to flush — durable writes already happened at commit time. */
    unload?(): Promise<void> | void
}

/** One service a cognet needs: the interface it means, and what breaks it when unmet. */
export type ServiceUse = {
    /** `chat@1`, `depth-metric@1` — or the cognet's own, `./interfaces/scene@1`. */
    interface: string
    /** The mind runs without it. Absent: required. */
    optional?: boolean
    /** Bounds on what the provider's `describe()` reports, field by field. */
    requires?: Readonly<Record<string, ServiceRequirement>>
    /**
     * The model that fills it, by the registry's id (`anthropic/claude-haiku-4.5`):
     * one, or candidates in order, the first that some route of the user's
     * carries being the one bound. Names WHAT model, never who serves it.
     * Only for an interface the machine's engines serve.
     *
     * The author's default, never the last word: what the agent grants the
     * use, and the user's pick for the primary, override it. A cognet can
     * choose its models; it can't overrule the person whose machine it runs on.
     */
    model?: string | readonly string[]
    /**
     * The use the user's model picker changes. At most one per cognet, across
     * `engines` and `uses`. A role or use named `main` is the primary when
     * none says so.
     */
    primary?: boolean
    /**
     * The most calls it would make at once. A request, never a threshold: a
     * machine with fewer slots serves them one after another, and
     * `describe().slots` says how many it got.
     */
    parallel?: number
    /**
     * How hard the model behind it should think, for a model that reasons: a
     * use that must answer before a person finishes speaking says `low`.
     * Only for `chat@1`; a model without a reasoning control ignores it.
     */
    effort?: EngineEffort
    /**
     * Whether a model that comes with tools of its own — a shell, the
     * machine's files — may use them, under the agent's policy. False: it only
     * thinks, and does what it does by running code in the agent. Absent:
     * yes. Only for `converse@1`.
     */
    tools?: boolean
}

/** What one field of `describe()` must be: exactly a value, within bounds, or holding each of a list. */
export type ServiceRequirement =
    | string
    | number
    | boolean
    | { min?: number; max?: number }
    | { includes: ReadonlyArray<string | number> }

/** One use, as the runtime holds it: what the cognet declared, and its interface as compiled. */
export type CognetUse = ServiceUse & {
    /** The interface's full name: `chat@1`, or `@cody/terry/scene@1` for the cognet's own. */
    named: string
    /** Each method's kind, and its parameters' names — the object a call's arguments are keyed by. */
    methods: Readonly<Record<string, { kind: "describe" | "call" | "stream" | "session"; params: readonly string[] }>>
    /** Where its conformance cases are, on this machine — absent for an interface that ships none. */
    conformance?: string
}
