import { createSdkMcpServer, query, tool, type HookCallback, type Options, type Query } from "@anthropic-ai/claude-agent-sdk"
import { z } from "zod"
import type { AxonConverseDriver, ConverseAnswer, ConverseBrief, ConverseConversation, ConverseHost, ConverseSink } from "@arcforge/types"
import { caughtUp } from "@arcforge/air"
import type { InstalledT } from "./installed"
import { Outbox } from "./outbox"
import { Tasks } from "./tasks"
import { START, Told } from "./told"
import { worded } from "./worded"

/** The server our one tool is offered on, and the name the model knows it by. */
const SERVER = "axon"
const RUN = `mcp__${SERVER}__run`

/** Longer than the gate a step is put to waits for a person, so that it is the gate that gives up. */
const DECIDING_SECONDS = 660

/**
 * Tools that ask the person something through a screen this is not. Without
 * them the model asks in words, which a chat can show.
 */
const SCREENS = ["AskUserQuestion", "EnterPlanMode", "ExitPlanMode"]


/**
 * ClaudeDriver — conversations with Claude, through the installed `claude`.
 *
 * One process a conversation, kept for as long as the conversation is open.
 * Every step it means to take is put to the machine first by a hook that runs
 * before each tool whatever Claude's own settings say, and that refuses if it
 * cannot answer.
 */
export function ClaudeDriver(opts: { model: string; installed: InstalledT }): AxonConverseDriver {
    return {
        kind: "converse",
        steers: true,
        sees: true,
        keeps: "claude",

        async open(brief, host, tell) {
            const begun = brief.resume === undefined || brief.before === START ? null : await resumed(brief, host, tell)
            if (begun) return begun
            // Named by us, so the id is known before a word is said.
            return converse(brief, host, tell, { sessionId: crypto.randomUUID() }, false)
        },
    }

    /** The conversation `resume` names, gone on with — or null when Claude has no such conversation. */
    async function resumed(brief: ConverseBrief, host: ConverseHost, tell: ConverseSink): Promise<ConverseConversation | null> {
        const from: Options = brief.before === undefined
            ? { resume: brief.resume! }
            : { resume: brief.resume!, forkSession: true, resumeSessionAt: brief.before, sessionId: crypto.randomUUID() }
        try {
            return await converse(brief, host, tell, from, true)
        } catch (cause) {
            if (cause instanceof Error && /no conversation found/i.test(cause.message)) return null
            throw cause
        }
    }

    async function converse(brief: ConverseBrief, host: ConverseHost, tell: ConverseSink, from: Options, goesOn: boolean): Promise<ConverseConversation> {
        const id = from.sessionId ?? from.resume!
        const outbox = Outbox()
        const answers = new Map<string, (answer: ConverseAnswer) => void>()
        const told = Told({ tell: tell, ours: RUN, outbox: outbox, resumed: goesOn })
        /** What was said to other models since Claude last had this: told to it with the next message. */
        let missed = brief.past.missed
        /** Whether we are closing it: its process ending is then no failure. */
        let closing = false

        const session = query({ prompt: outbox.messages(), options: { ...options(brief, host, answers, tell), ...from } })
        const tasks = Tasks({ tell: tell, release: () => session.backgroundTasks() })
        // Fails here for a program that will not start and for a conversation that is gone.
        await session.initializationResult()
        void listen(session)

        async function listen(live: Query): Promise<void> {
            try {
                for await (const message of live) {
                    told.hear(message)
                    await tasks.hear(message)
                }
                if (!closing) told.gone("Claude stopped without saying why")
            } catch (cause) {
                if (!closing) told.gone(cause instanceof Error ? cause.message : String(cause))
            } finally {
                tasks.gone()
            }
        }

        /** Nobody is going to answer what a stopped turn asked. */
        function abandon(): void {
            for (const [step, answer] of answers) answer({ step: step, ok: false, text: "The turn was stopped." })
            answers.clear()
        }

        return {
            id: id,
            resumed: goesOn,

            async say(said) {
                if (told.ended) throw new Error(`this conversation with Claude is over: ${told.ended}`)
                const content = worded(caughtUp(said, missed))
                missed = []
                told.sent(outbox.say(content), said.ref)
            },

            async answer(answer) {
                const waiting = answers.get(answer.step)
                if (!waiting) throw new Error(`Claude is not waiting for an answer to ${answer.step}`)
                answers.delete(answer.step)
                waiting(answer)
            },

            async interrupt() {
                if (!told.turning) return
                told.stopping()
                abandon()
                await session.interrupt()
            },

            background: () => tasks.background(),

            async close() {
                closing = true
                abandon()
                outbox.end()
                session.close()
                tasks.gone()
            },
        }
    }

    function options(brief: ConverseBrief, host: ConverseHost, answers: Map<string, (answer: ConverseAnswer) => void>, tell: ConverseSink): Options {
        const effort = host.effort()
        return {
            model: opts.model,
            ...(effort !== null ? { effort: effort } : {}),
            pathToClaudeCodeExecutable: opts.installed.required(),
            env: opts.installed.env,
            cwd: host.cwd,
            includePartialMessages: true,
            // Stopping a turn leaves alone what was put in the background: it was put there to go on.
            perTaskStopAffordance: true,
            // With tools it works as it does for them anywhere, their own instructions included. Without, theirs
            // are left out too: they may name programs to run, which is what it is being kept from — and it is
            // only what the mind says it is, not a programmer whose tools are missing.
            ...(host.tools
                ? { systemPrompt: { type: "preset", preset: "claude_code", append: brief.instructions }, settingSources: ["user", "project", "local"] }
                : { systemPrompt: brief.instructions, settingSources: [], tools: [] }),
            disallowedTools: SCREENS,
            ...(brief.runs ? { mcpServers: { [SERVER]: running(answers, tell) } } : {}),
            hooks: { PreToolUse: [{ hooks: [asking(host)], timeout: DECIDING_SECONDS, onFailure: "block" }] },
            // Reached only if the hook was not: nothing is allowed by having been missed.
            canUseTool: async name => ({ behavior: "deny", message: `${name} was not put to this machine's policy` }),
        }
    }
}

/** Every step, put to the machine before it is taken. */
function asking(host: ConverseHost): HookCallback {
    return async (given, id, { signal }) => {
        if (given.hook_event_name !== "PreToolUse") return {}
        const decided = (permissionDecision: "allow" | "deny", reason?: string) => ({
            hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: permissionDecision, ...(reason !== undefined ? { permissionDecisionReason: reason } : {}) },
        })
        // Running code in the agent is judged there, call by call, by the agent's own kernel.
        if (given.tool_name === RUN) return decided("allow")
        const verdict = await host.allow({ id: id ?? given.tool_use_id, tool: given.tool_name, input: (given.tool_input ?? {}) as Record<string, unknown> }, signal)
        return verdict.allow ? decided("allow") : decided("deny", verdict.reason)
    }
}

/** The one tool we give it: code, run in the agent, by the agent. */
function running(answers: Map<string, (answer: ConverseAnswer) => void>, tell: ConverseSink) {
    return createSdkMcpServer({
        name: SERVER,
        alwaysLoad: true,
        tools: [tool("run", "Run TypeScript in this agent. Its functions — the ones your instructions list — are already in scope. The value of the last expression is what you get back.", { code: z.string() }, async ({ code }) => {
            const step = crypto.randomUUID()
            const answer = await new Promise<ConverseAnswer>(resolve => {
                answers.set(step, resolve)
                tell({ kind: "run", step: step, text: code })
            })
            return { content: [{ type: "text", text: answer.text }], ...(answer.ok ? {} : { isError: true }) }
        })],
    })
}
