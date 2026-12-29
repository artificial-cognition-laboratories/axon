import { isEntryVisible, resolveVerbosity } from "../../../src/timeline"
import type { AxonEntry } from "@arcforge/types"
import { describe, it, expect } from "bun:test"

/**
 * A format violation is the model's retry, not the user's error.
 *
 * The runtime shows it to the MODEL (AIR renders axon:system:message into the
 * next tick's <system> block, which is what drives self-correction) and hides
 * it from the user, who cannot act on it. It briefly rendered as agent speech
 * — a diagnostic in the agent's own voice, indistinguishable from something
 * it chose to say — which is what this pins shut.
 */
function systemEntry(type: string): AxonEntry {
    return { type: "axon:system:message", data: { type, lang: "txt", content: "x" } } as AxonEntry
}

describe("Timeline visibility: format violations", () => {
    const verbosity = resolveVerbosity(undefined)

    it("hides a format violation from the user", () => {
        expect(isEntryVisible(systemEntry("format-violation"), verbosity)).toBe(false)
    })

    it("still hides hot-reload, the original cognition-only entry", () => {
        expect(isEntryVisible(systemEntry("hot-reload"), verbosity)).toBe(false)
    })

    it("hides the rejected reply that earned the violation", () => {
        // The model's own discarded output, kept only so the RETRY can see
        // what it sent. Nothing in the TUI rendered it, so it came out as an
        // empty bullet — a message with nothing beside it, at the top of a run.
        const malformed = {
            type: "axon:system:malformed",
            data: { content: "<text>a</text><text>b</text>", code: "OUTPUT_TOO_MANY_BLOCKS", attempt: 1 },
        } as unknown as AxonEntry
        expect(isEntryVisible(malformed, verbosity)).toBe(false)
    })

    it("hides the turn boundary — it is for the model, not the user", () => {
        // Committed so the model reads its own <done/> back. It has no payload,
        // so rendering it produced a bare bullet with nothing beside it, once
        // per turn. The user already sees a turn end: the prompt returns.
        const done = { type: "axon:agent:done", data: {} } as unknown as AxonEntry
        expect(isEntryVisible(done, verbosity)).toBe(false)
    })

    it("does not hide other system messages", () => {
        expect(isEntryVisible(systemEntry("note"), verbosity)).toBe(true)
    })

    it("hides an entry type this timeline cannot draw", () => {
        // entry-event.vue falls through to a default glyph, so an unknown type
        // renders as a bare bullet with nothing beside it — which shipped
        // twice. A missing line beats a meaningless one.
        const unknown = { type: "axon:something:new", data: {} } as unknown as AxonEntry
        expect(isEntryVisible(unknown, verbosity)).toBe(false)
    })

    it("never hides the agent's own speech", () => {
        const spoke = { type: "cognet:output:text", data: { content: "hi" } } as AxonEntry
        expect(isEntryVisible(spoke, verbosity)).toBe(true)
    })

    it("hides it at every verbosity — it is not a debug detail", () => {
        for (const session of ["quiet", "normal", "verbose"] as const) {
            const v = resolveVerbosity({ session })
            expect(isEntryVisible(systemEntry("format-violation"), v)).toBe(false)
        }
    })
})
