import { isVisible, resolveVerbosity } from "../../../src/timeline"
import { errorMap } from "@arcforge/err"
import type { AxonSessionEvent } from "@arcforge/types"
import { describe, it, expect } from "bun:test"

/**
 * What reaches the user, and what does not.
 *
 * The rule, in one line: **`fatal` means work stopped and the user must know;
 * `degraded` means the runtime absorbed it and the user cannot act.**
 *
 * ── Why this needed stating ─────────────────────────────────────────────────
 *
 * A tool call that fails is the ORDINARY path. The model reads the failure and
 * adapts — retries, picks another file, tells the user what it found — and the
 * tool-call row already shows it happened (the `Run(...)` prefix goes red).
 * Rendering a second full-width `AX-CAPSULE-018` incident card underneath says
 * the system broke when nothing did, and buries the failures that mean it
 * actually did.
 *
 * The previous filter caught only failures carrying a `commandId`, which is
 * the join key for "already drawn on a tool-call row". Correct as far as it
 * went, and it missed every absorbed failure with no row to be drawn on —
 * `BUS_HANDLER_FAILED` most of all, which appears 32 times in the sessions on
 * this machine for a subsystem no user has heard of.
 *
 * ── Why these read the real error map ───────────────────────────────────────
 *
 * A hand-written fixture can assert whatever severity it likes, and the one in
 * tool-failure.test.ts did exactly that: it tagged `AX-KERNEL-008` `degraded`
 * and asserted it was visible, when the map says `fatal`. The test passed for
 * a reason unrelated to the behaviour it claimed to check. Driving from errorMap
 * means these cannot drift from what the runtime actually emits.
 */

const normal = resolveVerbosity({ session: "normal" })
const quiet = resolveVerbosity({ session: "quiet" })
const verbose = resolveVerbosity({ session: "verbose" })

/** An `axon:error` carrying the REAL definition of `name` from the error map. */
function realError(name: keyof typeof errorMap, context: Record<string, unknown> = {}): AxonSessionEvent {
    const spec = errorMap[name] as { code: string; title: string; severity: string; source: string }
    return {
        id: `err-${spec.code}`,
        type: "axon:error",
        time: { ms: 0, seq: 1 },
        context: { agentId: "agent", sessionId: "session" },
        data: {
            error: {
                isAxonError: true,
                code: spec.code,
                title: spec.title,
                message: "something happened",
                severity: spec.severity,
                source: spec.source,
                context,
            },
        },
    } as unknown as AxonSessionEvent
}

describe("critical failures reach the user", () => {
    /**
     * Every one of these means the agent STOPPED. No tool-call row carries
     * them, and a user who does not see them is left with a dead agent and no
     * explanation.
     */
    const critical = [
        "CAPSULE_BOOT_FAILED",
        "CAPSULE_BOOT_TIMEOUT",
        "CAPSULE_SPAWN_FAILED",
        "CAPSULE_CONFINE_UNAVAILABLE",
        "CAPSULE_NET_UNRESOLVED",
        "CAPSULE_DOWN",
    ] as const

    for (const name of critical) {
        it(`shows ${name}`, () => {
            expect(isVisible(realError(name), normal)).toBe(true)
        })
    }

    it("shows them even at quiet — the one verbosity that shows only errors", () => {
        for (const name of critical) {
            expect(isVisible(realError(name), quiet)).toBe(true)
        }
    })

    it("shows a boot failure even when it carries a commandId", () => {
        // Severity outranks the row-ownership rule in the direction that
        // matters: a fatal error is never suppressed for having a join key.
        expect(isVisible(realError("CAPSULE_BOOT_FAILED", { commandId: "cmd-1" }), normal)).toBe(true)
    })
})

describe("a message that got no answer says why", () => {
    // Every provider failure ends the turn. Hidden, the agent just goes quiet:
    // a spent Claude allowance looked like a chat that had stopped working.
    const provider = (Object.keys(errorMap) as (keyof typeof errorMap)[]).filter(name => errorMap[name].code.startsWith("AX-PROVIDER-"))

    for (const name of provider) {
        it(`shows ${name}`, () => {
            expect(isVisible(realError(name), normal)).toBe(true)
        })
    }
})

describe("absorbed failures do not", () => {
    /**
     * Every one of these left the system running. The model sees the result
     * and adapts; the user has nothing to do about it.
     */
    const absorbed = [
        "CAPSULE_CMD_FAILED",
        "CAPSULE_FN_FAILED",
        "CAPSULE_PROC_DENIED",
        "CAPSULE_PROC_FAILED",
        "BUS_HANDLER_FAILED",
    ] as const

    for (const name of absorbed) {
        it(`hides ${name}`, () => {
            expect(isVisible(realError(name), normal)).toBe(false)
        })
    }

    it("recovers all of them at verbose — triage, not suppression", () => {
        for (const name of absorbed) {
            expect(isVisible(realError(name), verbose)).toBe(true)
        }
    })

    it("hides a policy denial, which is the policy WORKING", () => {
        // A blocked spawn is the sandbox doing its job. Reporting it as an
        // incident tells the user their agent is broken because it was
        // correctly stopped from doing something it may not do.
        expect(isVisible(realError("CAPSULE_PROC_DENIED", { procId: "p1", command: "rm" }), normal)).toBe(false)
    })
})

describe("the severity vocabulary these rules rest on", () => {
    it("agrees with the error map about what is fatal", () => {
        // If a code's severity is ever retuned, the filter's behaviour changes
        // with it — silently. This is the assertion that makes that loud.
        expect((errorMap.CAPSULE_BOOT_FAILED as { severity: string }).severity).toBe("fatal")
        expect((errorMap.CAPSULE_CMD_FAILED as { severity: string }).severity).toBe("degraded")
        expect((errorMap.BUS_HANDLER_FAILED as { severity: string }).severity).toBe("degraded")
    })

    it("treats an error with no severity as worth showing", () => {
        // Unknown shape off the wire, or an emitter that predates severity.
        // Showing a failure that might be critical beats hiding one that is.
        const event = {
            id: "err-x",
            type: "axon:error",
            time: { ms: 0, seq: 1 },
            context: { agentId: "agent", sessionId: "session" },
            data: { error: { isAxonError: true, code: "AX-???", message: "boom" } },
        } as unknown as AxonSessionEvent

        expect(isVisible(event, normal)).toBe(true)
    })
})
