import { err } from "@arcforge/err"
import { Mediation } from "@arcforge/kernel"
import type { AxonSessionT } from "@arcforge/session"
import { Policy, type AxonBlueprint, type AxonError, type ConverseTask, type AxonEscalate, type ConverseBrief, type ConverseHappened, type ConverseHost, type ConverseSaid, type ConverseServing, type ConverseStep, type ConverseVerdict, type EngineEffort, type ResolvedCapsulePolicy } from "@arcforge/types"
import { Turns } from "./turns"

type OversightOpts = {
    blueprint: AxonBlueprint
    session: AxonSessionT
    /** How hard the model is to think — see ConverseHost. */
    effort(): EngineEffort | null
    /** The person who decides what the policy leaves to them. Absent: nobody to ask, which refuses. */
    escalate?: AxonEscalate
}

/** How one of a model's own tools is judged. */
type Rule =
    /** It touches nothing outside the conversation. */
    | { kind: "free" }
    /** It runs a command line, found in this field. */
    | { kind: "shell"; field: string }
    /** It is one of the machine's verbs, by the name a policy already has for it, on what this field holds. */
    | { kind: "tool"; fn: string; field: string }

/**
 * The tools the models we know come with, as the policy a person wrote
 * understands them. `fs.write` means writing a file whoever does the writing,
 * so a rule about it governs the agent and the model alike. A tool not here is
 * judged under its own name, `model.<tool>`.
 */
const TOOLS: Readonly<Record<string, Rule>> = {
    Bash: { kind: "shell", field: "command" },
    Read: { kind: "tool", fn: "fs.read", field: "file_path" },
    Glob: { kind: "tool", fn: "fs.read", field: "path" },
    Grep: { kind: "tool", fn: "fs.read", field: "path" },
    Edit: { kind: "tool", fn: "fs.write", field: "file_path" },
    Write: { kind: "tool", fn: "fs.write", field: "file_path" },
    NotebookEdit: { kind: "tool", fn: "fs.write", field: "notebook_path" },
    WebFetch: { kind: "tool", fn: "web.fetch", field: "url" },
    WebSearch: { kind: "tool", fn: "web.search", field: "query" },
    // Every step its helpers take is asked about in its own right.
    Agent: { kind: "free" },
    Task: { kind: "free" },
    TaskCreate: { kind: "free" },
    TaskGet: { kind: "free" },
    TaskList: { kind: "free" },
    TaskUpdate: { kind: "free" },
    TaskOutput: { kind: "free" },
    TaskStop: { kind: "free" },
    TodoWrite: { kind: "free" },
    ToolSearch: { kind: "free" },
    Skill: { kind: "free" },
}

/** The names those verbs live under. Allowed where no policy speaks of them, as an agent's own tools are. */
const NAMESPACES = ["fs", "web", "model"]

const OWNER = "model"

/**
 * Oversight — what a model that works outside the agent's box may do there.
 *
 * The same policy as the agent's own tools, through the same gate: a rule
 * refuses, a rule allows, or a person is asked, and each is recorded in the
 * session. An agent whose policy builds a box gets no such model tools at all.
 * The box is the promise, and nothing out here could keep it.
 */
export function Oversight(opts: OversightOpts) {
    const resolved = Policy({ blueprint: opts.blueprint, tools: [...opts.blueprint.tools.map(tool => tool.name), ...NAMESPACES] })
    const gate = Mediation({
        policy: () => resolved.policy as ResolvedCapsulePolicy,
        session: opts.session,
        ...(opts.escalate ? { escalate: opts.escalate } : {}),
    })
    const confined = resolved.isolation !== "none"
    /** What each conversation has going beside it. */
    const beside = new Map<object, { running: number; tasks: ConverseTask[] }>()
    /** Steps allowed and not yet finished: the span each is recorded as. */
    const running = new Map<string, { fn: string; spanId: string; began: number }>()

    async function judged(step: ConverseStep, signal: AbortSignal): Promise<ConverseVerdict> {
        if (confined) return refused("This agent is confined, so your own tools are off. Run code in the agent instead.")
        const rule = TOOLS[step.tool] ?? { kind: "tool", fn: `model.${step.tool}`, field: "" }
        if (rule.kind === "free") return { allow: true }
        const subject = step.input[rule.field]
        const allowed = rule.kind === "shell"
            ? typeof subject === "string" && (await gate.shellCommand(subject, OWNER)).verdict === "allow"
            : await gate.check(rule.fn, typeof subject === "string" ? subject : "", [step.input], OWNER)
        // The person may have stopped the agent while the question was open.
        if (signal.aborted) return refused("The turn was stopped before this was decided.")
        return allowed ? { allow: true } : refused("The policy on this machine does not allow this, or the person said no. Do not look for a way around it; say what you need and why.")
    }

    /** What a step answered is in the conversation; its span says how it went. */
    function finish(id: string, failure: string | null): void {
        const step = running.get(id)
        if (!step) return
        running.delete(id)
        const ended = { module: OWNER, fn: step.fn, durationMs: Date.now() - step.began, spanId: step.spanId }
        const recorded = failure === null ? gate.emit.complete({ ...ended, result: null }) : gate.emit.failed({ ...ended, error: failure })
        // Nobody awaits a record. One that cannot be written is raised, as every failed write to the log is.
        recorded.catch(cause => failed(cause, "process:fn"))
    }

    /** A record that could not be written, raised where the session's errors go: it has its own way out, apart from the log. */
    function failed(cause: unknown, type: string): void {
        opts.session.reportError(err("SESSION_WRITE_FAILED", { cause: cause, context: { type: type } }))
    }

    /** What is going on beside all of them, on the record. */
    function count(of: object, running: number, tasks: ConverseTask[]): void {
        beside.set(of, { running: running, tasks: tasks })
        const all = [...beside.values()]
        opts.session.commit("axon:background", { running: all.reduce((sum, one) => sum + one.running, 0), tasks: all.flatMap(one => one.tasks) })
            .catch(cause => failed(cause, "axon:background"))
    }

    const host: ConverseHost = {
        cwd: opts.blueprint.paths.workspace,
        tools: !confined,
        effort: opts.effort,
        async allow(step, signal) {
            const verdict = await judged(step, signal)
            if (verdict.allow) running.set(step.id, { fn: step.tool, began: Date.now(), spanId: await gate.emit.start({ module: OWNER, fn: step.tool, args: [step.input] }) })
            return verdict
        },
    }

    return {
        host: host,

        /** A conversation's transcript could not be written. */
        failed(error: AxonError): void {
            opts.session.reportError(error)
        },

        /** The person is told, or they would wonder why the model had forgotten. */
        lost(id: string): void {
            opts.session.reportError(err("CONVERSATION_LOST", { context: { id: id } }))
        },

        /**
         * Keep the record of one conversation: each turn, and each step taken
         * in it. A step's closes when what came of it is known — or when its
         * turn ended without it.
         */
        watch(brief: ConverseBrief, serving: () => ConverseServing): (happened: ConverseHappened, said?: ConverseSaid) => void {
            const turns = Turns({ session: opts.session, brief: brief, serving: serving })
            const mine = new Set<string>()
            return (happened, said) => {
                turns.watch(happened, said)
                if (happened.kind === "background") count(turns, happened.running ?? 0, happened.tasks ?? [])
                if (happened.kind === "step" && happened.step !== undefined) mine.add(happened.step)
                if (happened.kind === "result" && happened.step !== undefined) finish(happened.step, happened.ok ? null : (happened.text ?? "").slice(0, 400))
                if (happened.kind !== "ended") return
                for (const id of mine) finish(id, "the turn ended before this finished")
                mine.clear()
            }
        },
    }
}

export type OversightT = ReturnType<typeof Oversight>

function refused(reason: string): ConverseVerdict {
    return { allow: false, reason: reason }
}
