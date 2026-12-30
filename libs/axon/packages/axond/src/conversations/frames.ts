import type { BootProgress, Talking, UnitTiming } from "@arcforge/platform/build/runtime"
import type { AxonBlueprint, EngineBinding, EngineEffort } from "@arcforge/types"
import type { Ask } from "./asks"

/** Something an agent committed to its session, or let be heard live. */
export type FeedEvent = { type: string; time: { ms: number; seq: number }; data: unknown; context?: unknown }

/** An agent that is up, as someone joining it is told of it. */
export type Described = {
    session: string
    name: string
    /** Its project folder. */
    root: string
    /** The folder its work is done in. */
    workspace: string
    pid: number
    tier: "none" | "auto" | "container" | "hardened"
    blueprint: AxonBlueprint
    /** Kernel events before this one were let go of, and are only on disk. */
    kernelFloor: number
    /** It lives in a world it was sent into: leaving it never stops it. */
    kept: boolean
}

/** What an agent thinks with now, by role. */
export type Engines = { primary: string | null; effort: EngineEffort | null; bindings: Record<string, EngineBinding> }

/** Where things stand with an agent: the same for everyone who has it open. */
export type Standing = { talk: Talking; asks: Ask[]; engines: Engines | null }

/**
 * What crosses to someone who has an agent open, in order: how its boot is going, then what it is,
 * then everything in its log so far, then everything as it happens.
 */
export type Frame =
    | { kind: "progress"; progress: BootProgress }
    | { kind: "timing"; timing: UnitTiming }
    | { kind: "ready"; agent: Described }
    | { kind: "events"; events: FeedEvent[] }
    /** All that came before is here: what follows is live. */
    | { kind: "live" }
    | { kind: "standing"; standing: Standing }
    | { kind: "blueprint"; blueprint: AxonBlueprint }
    /** What its code printed. */
    | { kind: "printed"; text: string }
    /** The agent stopped. A stream that ends without this was cut, and can be taken up again. */
    | { kind: "closed" }
    | { kind: "beat" }
