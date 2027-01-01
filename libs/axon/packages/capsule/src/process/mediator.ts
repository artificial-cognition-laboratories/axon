import { randomUUID } from "node:crypto"
import { decideShell, evaluateRule, isMemberBag, POLICY_WILDCARD } from "@arcforge/types"
import type { EffectiveRule, ResolvedCapsulePolicy, ShellDecision } from "@arcforge/types"

import type { InProcWireT as SandboxWireT } from "../inproc/emitter"
import type { ExecutionT } from "./execution"

type MediatorOpts = {
    policy: ResolvedCapsulePolicy
    wire: SandboxWireT
    /**
     * Which command is running, so a denial can name the block it belongs to.
     *
     * Same store `activities` correlates through. Without it a
     * `process:policy:denied` was an orphan on the log — real, durable, and
     * impossible to attach to the `Run(...)` that provoked it, which is why
     * no surface ever rendered one.
     */
    execution: ExecutionT
}

export type MediatorT = {
    /**
     * Decide one program execution.
     *
     * Distinct from `check` because the question is different: this resolves an
     * argv to the program it ACTUALLY runs — through `env`, `nice`, an absolute
     * path, or a shell — and decides on that. The rule it replaced glob-matched
     * a command string, which `git  push`, `env git push` and `sh -c "git
     * push"` each defeated while naming the same binary.
     */
    shell(argv: string[], command?: string): Promise<ShellDecision>
    /**
     * Check one call against policy. `fn` is fully qualified ("process.spawn",
     * "network.api.github.com", "math.add"); `subject` is the string the rule
     * matches against (a command, host, or tool-specific value). Resolves once
     * allow/deny is known — escalation is a round trip to the host, awaited here.
     */
    check(fn: string, subject: string, args: unknown[], owner?: string): Promise<boolean>
    update(policy: ResolvedCapsulePolicy): void
}

/**
 * The built-in verbs the mediator resolves by exact name.
 *
 * `shell.spawn` is the only one left. `process.run` is gone: execution is now
 * decided by `decideShell`, which reasons about the PROGRAM rather than
 * matching a glob against a command string — see policy-shell.ts for the four
 * spellings that defeated the old form.
 */
const MODULE_RULES: Record<string, (policy: ResolvedCapsulePolicy) => EffectiveRule | undefined> = {
    "shell.spawn": p => spawnRule(p.shell),
}

/** The spawn verdict, whichever of its two authored shapes was used. */
function spawnRule(shell: ResolvedCapsulePolicy["shell"]): EffectiveRule | undefined {
    const spawn = shell?.spawn
    if (spawn !== null && typeof spawn === "object" && "rule" in spawn) return spawn.rule
    return spawn as EffectiveRule | undefined
}

/**
 * Mediator — the sandbox's policy enforcement point. Every tool call and
 * proc:spawn routes through check() before it runs. Default is deny: an
 * fn with no matching rule, or a rule that gives no verdict, is denied —
 * a capsule must never grant capability by omission.
 */
export function Mediator(opts: MediatorOpts): MediatorT {
    let policy = opts.policy
    const { wire, execution } = opts

    /** The block this denial belongs to, or null for a host-initiated call. */
    function commandId(): string | null {
        return execution.current?.id ?? null
    }

    const pending = new Map<string, (allow: boolean, reason?: "headless") => void>()

    wire.onCommand(cmd => {
        if (cmd.type !== "policy:response") return
        const resolve = pending.get(cmd.id)
        if (!resolve) return
        pending.delete(cmd.id)
        resolve(cmd.allow, cmd.reason)
    })

    /**
     * One rule against one subject.
     *
     * Delegates to `evaluateRule` in @arcforge/types rather than reimplementing
     * the precedence. This file used to carry its own copy — along with its own
     * glob matcher, its own `isMemberBag`, and its own POLICY_WILDCARD literal
     * — because it was GUEST code that could not import across the subprocess
     * boundary, and a test asserted the two copies agreed.
     *
     * That boundary is gone: the capsule is a scope inside the agent's own
     * process, not a process of its own. Two implementations of one precedence
     * rule is how a call gets permitted on one path and denied on the other,
     * with nothing to say which is right.
     *
     * Deny-by-omission is preserved: `evaluateRule` returns undefined for a
     * rule that was never declared, and a mediator must never grant capability
     * by omission.
     *
     * The reason is the code a refusal is recorded and told with, in the same
     * words `decideShell` uses: `denied` when a rule names it and says no,
     * `not-allowed` when nothing permits it. Their fixes are opposite — remove
     * a rule, or add one — which is why the model is told which.
     */
    function evaluate(rule: EffectiveRule | undefined, subject: string): { verdict: "allow" | "deny" | "escalate"; reason: string } {
        const resolved = evaluateRule(rule, subject, "agent")
        if (resolved === undefined) return { verdict: "deny", reason: "not-allowed" }
        if (resolved.verdict !== "deny") return { verdict: resolved.verdict, reason: resolved.verdict }
        // No source: no layer declared a rule, so nothing permits it.
        const source = resolved.source
        const named = source !== undefined && (source.pattern !== undefined || source.rule === false)
        return { verdict: "deny", reason: named ? "denied" : "not-allowed" }
    }

    /**
     * `shell.spawn` resolves by exact fn via MODULE_RULES — the one built-in
     * verb still decided by a rule. Everything else is a custom tool
     * (policy.tools, keyed by namespace), resolved by walking the fn's address
     * from most specific to least since tools cannot be enumerated in a static
     * table.
     *
     * Program execution is NOT here: `decideShell` answers it, because the
     * question is which binary a command actually runs rather than which rule
     * an address maps to.
     */
    function resolveRule(fn: string, owner?: string): EffectiveRule | undefined {
        const builtin = MODULE_RULES[fn]?.(policy)
        if (builtin !== undefined) return builtin

        // An exact key wins; a `*` entry catches everything else.
        //
        // The wildcard is what a bare `tools: "escalate"` normalises to (see
        // Blueprint), and it is also authorable directly alongside named keys.
        // Specific-beats-wildcard is ordinary glob precedence, and it is what
        // makes `{ "*": "escalate", fs: true }` mean what it reads as.
        const head = fn.split(".")[0]!

        // The ADDRESS walk, most specific first — `fs.read` → `fs` → `*`.
        // The policy map mirrors the agent's global scope one-for-one, so a
        // rule and a call site are the same string. Resolved off `fn`, never
        // `owner`: owner is the module an export came from, which is a fact
        // for the audit record and not an address anyone writes a rule
        // against.
        const dot = fn.indexOf(".")
        const member = dot === -1 ? undefined : fn.slice(dot + 1)
        const entry = policy.tools?.[head]

        if (isMemberBag(entry)) {
            // A bag with no rule for this member falls through to `*`; the
            // bag itself says nothing about members it does not name.
            if (member !== undefined && member in entry) return entry[member]
            return policy.tools?.[POLICY_WILDCARD] as EffectiveRule | undefined
        }

        return (entry as EffectiveRule | undefined) ?? policy.tools?.[POLICY_WILDCARD] as EffectiveRule | undefined
    }

    async function check(fn: string, subject: string, args: unknown[], owner?: string): Promise<boolean> {
        const module = owner ?? fn.split(".")[0]!
        const rule = resolveRule(fn, owner)
        const { verdict, reason } = evaluate(rule, subject)

        if (verdict === "allow") return true
        if (verdict === "deny") {
            wire.emit("process:policy:denied", { id: randomUUID(), commandId: commandId(), module, fn, args, rule: reason })
            return false
        }

        return await escalate(fn, args, module, reason)
    }

    /**
     * Ask the host, and record the answer.
     *
     * Extracted from `check()` because `shell()` must reach it WITHOUT rule
     * resolution. `decideShell` already weighed the shell policy and returned
     * "escalate"; sending that through `check()` re-resolved a TOOLS rule for
     * an address like `shell.run:axon`, found none — a program is not a tool
     * and never has one — and denied by omission. The escalate verdict was
     * computed and then thrown away, which is why an agent with no policy was
     * refused instead of asked.
     */
    async function escalate(fn: string, args: unknown[], module: string, rule: string): Promise<boolean> {
        // Escalate — round trip to the host, with no deadline on a human answer.
        const id = randomUUID()

        return new Promise<boolean>(resolve => {
            /**
             * A refused escalation is a DENIAL, and says so on the record.
             *
             * Only the immediate `verdict === "deny"` path emitted one, so a
             * call the user was asked about and declined settled silently:
             * the escalation event said it was asked, nothing said the answer
             * was no. A surface reading the log could show the question and
             * never the outcome.
             *
             * `rule` carries WHICH refusal it was — the user said no, or
             * nobody was available to answer. Those are different facts and a person
             * debugging a blocked agent needs to tell them apart.
             */
            const settle = (allow: boolean, reason: "escalation-denied" | "escalation-headless") => {
                if (!allow) {
                    wire.emit("process:policy:denied", {
                        id: randomUUID(), commandId: commandId(), module, fn, args, rule: reason,
                    })
                }
                resolve(allow)
            }

            /**
             * REGISTER BEFORE ANNOUNCING.
             *
             * Across a wire the order did not matter: the escalation went out
             * over stdout and any answer came back on a later tick, by which
             * time this resolver was long since in place.
             *
             * In one heap `emit` is synchronous all the way through — the
             * decider is called and its answer delivered inside this very
             * call. Announcing first meant the response arrived before there
             * was anything to receive it, the resolver was registered into a
             * conversation that had already finished, and the call sat until
             * the 30s timeout denied it. A policy answered instantly still
             * took half a minute to be refused.
             */
            pending.set(id, (allow, reason) => {
                settle(allow, reason === "headless" ? "escalation-headless" : "escalation-denied")
            })

            wire.emit("process:policy:escalation", { id, commandId: commandId(), module, fn, args, rule })
        })
    }

    /**
     * Program execution. Denials are reported with the REASON — `raw-shell` and
     * `not-allowed` are different mistakes and the model can act on the
     * difference; "denied by policy" tells it nothing it can fix.
     */
    async function shell(argv: string[], command?: string): Promise<ShellDecision> {
        // `command` is the unsplit line — the only form in which a chain is
        // still visible. See decideShell.
        const decision = decideShell(policy.shell, argv, command)
        if (decision.verdict === "allow") return decision

        if (decision.verdict === "deny") {
            wire.emit("process:policy:denied", {
                id: randomUUID(), commandId: commandId(), module: "shell", fn: `shell.run:${decision.program}`,
                args: argv, rule: decision.reason,
            })
            return decision
        }

        // Straight to the ask — see escalate(). Routing through check() here
        // re-resolved a tools rule for a program address and denied by omission.
        const allowed = await escalate(`shell.run:${decision.program}`, argv, "shell", decision.reason)
        return { ...decision, verdict: allowed ? "allow" : "deny" }
    }

    return {
        check,
        shell,
        update(next: ResolvedCapsulePolicy) {
            policy = next
        },
    }
}
