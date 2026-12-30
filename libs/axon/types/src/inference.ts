import type { EngineEffort } from "./engine"

/**
 * Inference requirements and supply — the contract between what a cognet
 * NEEDS and what a user HAS.
 *
 * The indirection is the point, and it is the same one `models:` already
 * makes for weights: the cognet declares a NAME it made up and the shape of
 * the thing that name stands for; the user declares a POOL of providers; a
 * resolver connects them. Neither side learns about the other. A cognet that
 * could name a provider would stop being portable to a machine that has a
 * different one, and a user who had to name a cognet's roles would be wiring
 * — which is the thing this exists to abolish.
 *
 * @see https://axon.arclabs.it/docs/v2/cognets/engine/kernel-contract
 */

/**
 * How an engine is CALLED. Closed, small, and expensive to extend on
 * purpose — each member is a distinct handle shape on the kernel ABI, so
 * adding one adds a verb.
 *
 * This is the axis that survives contact with the ~60 task tags a model hub
 * publishes, because those are discovery labels (three names for "image+text
 * in, text out") while these are interaction patterns. Summarization and
 * translation are prompts, not kinds; depth estimation and object detection
 * differ only in what the returned bytes MEAN, which is deliberately not
 * this package's business.
 *
 * - "generate"  — autoregressive, streamed, sampled. LLMs, VLMs, most TTS.
 * - "transform" — one shot in, one shot out. ASR, embeddings, classifiers,
 *                 detection, depth, segmentation, image generation.
 * - "stream"    — stateful sequential feed, order significant. VAD,
 *                 streaming ASR, trackers. Needs a session handle because
 *                 hidden state lives across calls.
 * - "converse"  — a whole agent, which keeps its own history and calls its
 *                 own tools. Sent only what is new. See converse.ts. Reached
 *                 through `converse@1`, never as a role in `engines:`.
 */
export type EngineType = "generate" | "transform" | "stream" | "converse"

/** The kinds a model's weights can be run as on this machine. A conversation is held by a program, never by weights. */
export type WeightEngineType = Exclude<EngineType, "converse">

/**
 * What crosses the boundary, in and out.
 *
 * Open-ended by intent: this is a MATCHING vocabulary, not a payload
 * taxonomy. The kernel refuses to interpret what a depth map or an embedding
 * means — same refusal `models:` already makes about weights — so a member
 * here only has to be specific enough for a resolver to tell two models
 * apart.
 *
 * "score", "vector", "depth" and "detections" are output shapes rather than
 * modalities in the strict sense. They earn their place because a cognet
 * asking for a VAD and a cognet asking for speech-to-text both say
 * `in: "audio"`, and the output is the only thing that separates them — and
 * an image encoder and an object detector both take `in: "image"`.
 */
export const MODALITIES = [
    "text",
    "image",
    "audio",
    "video",
    "vector",
    "score",
    "depth",
    /** Located things: a box, a label and a confidence each. */
    "detections",
    /**
     * A descriptor per patch of an image, on the grid the encoder tiles it
     * with — not one pooled `vector`. What a perception stack stacks with its
     * other fields; an encoder that can only pool cannot fill a role asking
     * for this.
     */
    "features",
    /** Regions of an image, one per prompt point, each with how sure the model is of it. */
    "masks",
    /**
     * Answers to questions about a state: one of named choices, or a level on
     * a scale, each with the probability the model gave every option. What a
     * decision model returns in place of text.
     */
    "decisions",
] as const

/**
 * One member of `MODALITIES`. The list is a value so that anything checking
 * stored or declared metadata checks against THIS list — a second copy is
 * how a new modality ends up refused as invalid by a reader nobody updated.
 */
export type Modality = typeof MODALITIES[number]

/**
 * An image, as it crosses to an engine.
 *
 * Raw pixels rather than an encoded file, because what a perception stack
 * holds is pixels — it decoded the frame to look at it — and a crop of one is
 * pixels too. Re-encoding a crop to JPEG to hand it to a model would spend
 * time to lose information.
 *
 * `data` is base64 because the call crosses a JSON socket, where a typed
 * array arrives as an index-keyed object nine hundred entries long.
 */
export type ImageInput = {
    kind: "image"
    width: number
    height: number
    /** RGB only. A channel count is stated rather than inferred so a mismatch fails at the seam. */
    channels: 3
    /** Row-major RGB bytes, base64. */
    data: string
}

/**
 * Sound, as an engine takes or returns it: mono samples between -1 and 1, as
 * float32 little-endian bytes, base64 — across a JSON socket for the reason
 * `ImageInput` is. `rate` is samples a second, stated rather than assumed: a
 * speech model hears at one rate, and the engine converts to it, so a caller
 * never has to know which.
 */
export type SoundData = {
    kind: "sound"
    rate: number
    /** Float32 little-endian samples, base64. */
    data: string
}

/**
 * A tensor, as it comes back from an engine.
 *
 * Binary, base64, for the reason `ImageInput` is: a feature grid is ~900k
 * numbers, which as a JSON array is ~9MB of text to write and parse per call
 * and as float32 bytes is 3.5MB. Little-endian, row-major, `dims` outermost
 * first.
 */
export type TensorOutput = {
    kind: "tensor"
    dims: number[]
    dtype: "float32" | "uint8"
    /** Row-major bytes, little-endian, base64. */
    data: string
}

/**
 * What a `features` engine returns for an `ImageInput`: one descriptor per
 * patch, `[rows, cols, dim]`, at the image's OWN size — never resized or
 * cropped to what the encoder was trained at. The caller chose the size
 * because the grid it gets back has to line up with everything else it
 * measures; an adapter that cropped to 224px would hand back descriptors of
 * a picture nobody asked about.
 *
 * `patch` is how many image pixels one cell covers, so the caller can place
 * the grid without knowing which model filled the role. The image's sides
 * must be multiples of it; an image that is not is refused, not padded.
 */
export type FeatureGrid = {
    kind: "features"
    patch: number
    grid: TensorOutput
}

/** What a `masks` engine takes: an image, and the points to find a region at. */
export type SegmentInput = {
    kind: "segment"
    image: ImageInput
    /** In the image's own pixels. Each yields one mask. */
    points: Array<{ x: number; y: number }>
}

/**
 * What a `masks` engine returns: one region per point, in point order. Each
 * mask is `[rows, cols]` of 0/1 covering the WHOLE image (coarser than it —
 * scale by width/cols), with `score` the model's own estimate of its
 * quality, 0..1.
 */
export type Masks = {
    kind: "masks"
    masks: Array<{ mask: TensorOutput; score: number }>
}

/**
 * What a `depth` engine returns for an `ImageInput`: how near each part of
 * the picture is, `[rows, cols]` float32 covering the WHOLE image (coarser
 * than it — scale by width/cols).
 *
 * RELATIVE and INVERSE, as a monocular model gives it: a larger number is
 * nearer, there is no unit, and the scale of one answer says nothing about
 * the scale of the next. Ordering within one answer is all it claims.
 */
export type DepthMap = {
    kind: "depth"
    depth: TensorOutput
}

/**
 * One named engine a cognet requires, as declared in `cognet.config.ts`.
 *
 * CONSTRAINTS ARE STRUCTURAL ONLY. Every field here is something that
 * BREAKS the brain when unmet, never something that merely makes it worse:
 * a context window too small means the render does not fit; a text-only
 * model handed an image cannot answer at all. Quality is deliberately
 * absent — a weak model still parses, still fits, and still runs, so which
 * one to use is the user's tradeoff to make and never the cognet's to
 * refuse. That is also what keeps model benchmarking off this critical
 * path: nothing here needs a score to be resolvable.
 */
export type EngineRequirement = {
    /** Which handle shape the cognet's code is written against. */
    type: EngineType

    /** Accepted input modalities. A single value is shorthand for one. */
    in: Modality | Modality[]

    /** Produced output modalities. A single value is shorthand for one. */
    out: Modality | Modality[]

    /**
     * Modalities that improve this role but are not required for it to run.
     *
     * Resolution prefers candidates covering these after honoring an explicit
     * user model choice, then falls back to any candidate satisfying `in`.
     * The bound handle reports what it actually got.
     */
    prefer?: {
        in?: Modality | Modality[]
        out?: Modality | Modality[]
    }

    /**
     * Minimum usable context window, in tokens. Only meaningful for
     * "generate" — a VAD has no context and declaring one is a category
     * error the resolver ignores rather than fails on.
     */
    context?: number

    /**
     * The models that may fill it, by registry id, in order of preference —
     * the first one the catalogue offers wins. Absent: any model that fits.
     * Matched against a capability's own id, exactly, on any route.
     */
    model?: readonly string[]

    /** The reply must be parseable as structured output (AIR blocks, JSON mode). */
    structured?: boolean

    /**
     * This role is fanned out — the cognet issues several calls at once and
     * wants as many as it can get.
     *
     * A REQUEST, never a threshold. The count a cognet would name is a fact
     * about a machine it cannot see, and asserting one turns "runs slowly"
     * into "refuses to install" for exactly the users who most need it to
     * degrade. One slot is N sequential calls: slower, still correct, never
     * zero. A cognet that wants to branch on how much it got reads `slots`
     * off the handle.
     */
    parallel?: boolean

    /**
     * The brain runs without this. Absent means required, and a required
     * role with no candidate is a hard failure at prepare.
     *
     * This is the whole degradation story: a cognet checks
     * `kernel.engine.has(name)` and takes a cheaper path when a role is
     * unfilled, which is what lets compression, filtering and attention land
     * without breaking a user who has one local model and no network.
     */
    optional?: boolean

    /**
     * This role is what the user's model picker edits.
     *
     * A CONVENTION of the binding layer, never a privilege in the kernel:
     * the handle a primary role returns is identical to any other. It exists
     * because "the current model" has to mean something to a UI, and naming
     * the role explicitly beats hardcoding the string "main" — a cognet with
     * two peer reasoners must not be forced to call one of them main.
     *
     * At most one per cognet.
     */
    primary?: boolean
}

/**
 * What a cognet declares — role name to requirement.
 *
 * A MAP, for the reason `models:` is a map: the key is the brain's own
 * vocabulary. `kernel.engine("percept")` says what the engine is FOR, and
 * swapping what fills it is the user's business, expressed nowhere in the
 * cognet's source.
 */
export type EngineRequirements = Record<string, EngineRequirement>

/**
 * One model a provider can actually supply, normalized across providers.
 *
 * The supply-side counterpart of EngineRequirement, and the thing a resolver
 * matches against. Deliberately a superset of what any single provider
 * reports: a field a provider cannot answer is absent, never fabricated, and
 * a matcher treats absent as "unknown" rather than "no" for everything
 * except the constraints a cognet declared.
 */
export type EngineCapability = {
    /** Provider-qualified identifier, e.g. "anthropic/claude-sonnet-4-6". */
    id: string

    /** Which provider can supply it — the route, in picker terms. */
    provider: string

    /** Human label for pickers and diagnostics. */
    name: string

    type: EngineType
    in: Modality[]
    out: Modality[]

    /** Converse only: whether something said mid-turn reaches the turn it is in. */
    steers?: boolean

    /** A stand-in for a model, for tests and trying things out: it never holds a conversation unless it was asked for by name. */
    standin?: boolean

    /** Context window in tokens. Absent when the source does not report one. */
    context?: number

    /** Structured output is supported. Absent means unknown. */
    structured?: boolean

    /**
     * Runs on this machine rather than over the network.
     *
     * The one fact that decides whether an agent works with the network off,
     * which is why it is a first-class field and not an inference from the
     * provider name.
     */
    local?: boolean

    /**
     * Concurrent calls this binding can sustain. Absent means unbounded
     * (the ordinary answer for a hosted route); 1 means strictly sequential.
     */
    slots?: number

    /** Weights footprint in bytes — what a local admission check measures against. */
    bytes?: number

    /** The efforts it can be asked for, least first. Absent means asking for one changes nothing. */
    efforts?: readonly EngineEffort[]
}

/**
 * A resolved binding: the role, and what got put in it.
 *
 * The cognet never sees this. It is what `axon prepare` reports, what the
 * TUI renders, and what the kernel holds so `kernel.engine(name)` is a map
 * lookup rather than a query — resolution happens once, at boot, so a call
 * site can never block on it and can never fail differently on the second
 * tick than the first.
 */
/**
 * Sanitized facts about one resolved role.
 *
 * Safe to cross confinement: these describe what the handle can do, never
 * which provider/model supplies it or which credential reaches it.
 */
export type ResolvedEngineFacts = {
    type: EngineType
    context?: number
    modalities: { in: Modality[]; out: Modality[] }
    slots: number
    /** Converse only: whether something said mid-turn reaches the turn. */
    steers?: boolean
    /** The effort the use asks of it, carried to every call it makes. */
    effort?: EngineEffort
}

export type EngineBinding = {
    /** Reasoning effort reported by the live driver; absent when unknown or inapplicable. */
    effort?: EngineEffort
    role: string
    requirement: EngineRequirement
    capability: EngineCapability
    /** Concurrency actually granted — what the handle reports as `slots`. */
    slots: number
}

/** Why a role could not be filled — one entry per unmet requirement. */
export type EngineUnmet = {
    role: string
    requirement: EngineRequirement
    /**
     * Human-readable account of what was rejected and why, one line per
     * near-miss candidate. Present so `axon prepare` can say "your models
     * fit everything except the 100k context" instead of "unresolved".
     */
    reasons: string[]
}

/**
 * The outcome of resolution — every role accounted for, nothing thrown.
 *
 * Total rather than throwing because the caller decides severity: a missing
 * OPTIONAL role is ordinary and the brain degrades around it, while a
 * missing required one must stop `axon prepare`. A resolver that threw would
 * make the first case impossible to express.
 */
export type EngineResolution = {
    bound: EngineBinding[]
    /**
     * The model the agent pinned, when nothing available could supply it.
     *
     * A pin is a preference, so an unsatisfiable one is not an error — the
     * agent still runs on whatever ranking chose. But it must not be SILENT:
     * a user who picked a model and got a different one has to be told which,
     * and why, or the picker looks broken. Absent when there was no pin, or
     * when the pin was honoured.
     */
    unhonoured?: { pin: string; reason: string }
    /** Unfilled roles, both optional and required. */
    unmet: EngineUnmet[]
    /** Unfilled roles that were NOT optional — non-empty means the agent cannot run. */
    missing: EngineUnmet[]
}

/** What a model takes in, gives back, and how it is called — read off its task. */
export type ModelShape = {
    type: WeightEngineType
    in: Modality[]
    out: Modality[]
}

const TEXT_GENERATION: ModelShape = { type: "generate", in: ["text"], out: ["text"] }

/**
 * Hugging Face task tags → model shape. THE one table.
 *
 * It lived twice — an exact-match table in @arcforge/engines and a substring
 * matcher in axond's catalogue — and the two disagreed: the substring version
 * read `image-feature-extraction` as `feature-extraction` and advertised
 * DINOv2 as a TEXT encoder, so no role asking for image → vector could ever
 * resolve to it. Two places that interpret a vocabulary are two chances to
 * interpret it differently.
 *
 * Exact match on purpose. An unknown tag has NO shape — never a guess — so a
 * reader can tell "nobody wrote this down" from a confident lie.
 */
const PIPELINE_TAGS: Record<string, ModelShape> = {
    "text-generation": TEXT_GENERATION,
    "text2text-generation": TEXT_GENERATION,
    "image-text-to-text": { type: "generate", in: ["text", "image"], out: ["text"] },
    "audio-text-to-text": { type: "generate", in: ["text", "audio"], out: ["text"] },
    // A transform, not a generation: text in, one sound out. `generate` is the
    // conversation shape — messages in, text streamed out — which synthesis is not.
    "text-to-speech": { type: "transform", in: ["text"], out: ["audio"] },
    "text-to-audio": { type: "transform", in: ["text"], out: ["audio"] },
    "text-to-image": { type: "transform", in: ["text"], out: ["image"] },
    "text-to-video": { type: "transform", in: ["text"], out: ["video"] },
    "automatic-speech-recognition": { type: "transform", in: ["audio"], out: ["text"] },
    "image-to-text": { type: "transform", in: ["image"], out: ["text"] },
    "feature-extraction": { type: "transform", in: ["text"], out: ["vector"] },
    "sentence-similarity": { type: "transform", in: ["text"], out: ["vector"] },
    "image-feature-extraction": { type: "transform", in: ["image"], out: ["vector"] },
    "depth-estimation": { type: "transform", in: ["image"], out: ["depth"] },
    "image-classification": { type: "transform", in: ["image"], out: ["text"] },
    "object-detection": { type: "transform", in: ["image"], out: ["detections"] },
    "zero-shot-object-detection": { type: "transform", in: ["image", "text"], out: ["detections"] },
    "image-segmentation": { type: "transform", in: ["image"], out: ["image"] },
    "text-classification": { type: "transform", in: ["text"], out: ["text"] },
    "token-classification": { type: "transform", in: ["text"], out: ["text"] },
    "audio-classification": { type: "transform", in: ["audio"], out: ["text"] },
    "voice-activity-detection": { type: "stream", in: ["audio"], out: ["score"] },
}

/** A task tag's shape, or null for a tag nobody has described. */
export function shapeOfPipelineTag(tag: string | undefined): ModelShape | null {
    if (!tag) return null
    return PIPELINE_TAGS[tag.toLowerCase()] ?? null
}

/** Supervisor-side model selection; inventory may change while an agent runs. */
export type EngineSelection = {
    readonly primary: string | null
    has(role: string): boolean
    get(role: string): { binding: EngineBinding }
    refresh(provider: string): Promise<void>
    select(model: string): EngineCapability | null | Promise<EngineCapability | null>
    /** Every model this user has that the primary role could run on. */
    choices(): Promise<readonly EngineCapability[]>
    /** How hard the primary role is asked to think. Null leaves it to the model. */
    readonly effort: EngineEffort | null
    think(effort: EngineEffort | null): void
}
