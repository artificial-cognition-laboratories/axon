import type { AxonConverseDriver, ConverseAnswer, ConverseBrief, ConverseConversation, ConverseHost, ConverseSaid, ConverseSink } from "@arcforge/types"
import { caughtUp } from "@arcforge/air"
import { Gate, type GateT } from "./gate"
import type { CodexHook, InstalledT } from "./installed"
import { Told, type ToldT } from "./told"

/** Our one tool, as Codex is told of it. */
const RUN = {
    type: "function",
    name: "run",
    description: "Run TypeScript in this agent. Its functions — the ones your instructions list — are already in scope. The value of the last expression is what you get back.",
    inputSchema: { type: "object", properties: { code: { type: "string" } }, required: ["code"], additionalProperties: false },
}

/** The `mark` of the first message: there is nothing before it to go on from. */
const START = "start"

/**
 * What the Codex app adds to the program: a browser, the desktop, its
 * plugins, helpers of its own. They reach past what a policy here speaks of.
 */
const APART = ["apps", "plugins", "browser_use", "browser_use_external", "in_app_browser", "computer_use", "multi_agent"].flatMap(name => ["--disable", name])

/** For a mind that wants only its thinking: nothing to reach out with, and none of the person's notes on how to use it. */
const THINKING = ["-c", `web_search="disabled"`, "-c", "project_doc_max_bytes=0"]

type Thread = { thread: { id: string; turns: ReadonlyArray<{ id: string }> } }
type Params = Readonly<Record<string, unknown>>

/**
 * CodexDriver — conversations with Codex, through the installed `codex`.
 *
 * One process a conversation, kept for as long as the conversation is open.
 */
export function CodexDriver(opts: { model: string; sees: boolean; installed: InstalledT }): AxonConverseDriver {
    return {
        kind: "converse",
        steers: true,
        sees: opts.sees,
        keeps: "codex",

        async open(brief, host, tell) {
            const told = Told({ tell: tell })
            const gate = await Gate({ installed: opts.installed, host: host, tell: tell, ours: RUN.name })
            const answers = new Map<string, (answer: ConverseAnswer) => void>()
            try {
                const program = await opts.installed.start([...gate.args, ...APART, ...(host.tools ? [] : THINKING)], {
                    note: (method, params) => told.hear(method, params),
                    request: (method, params) => asks(method, params, { gate: gate, answers: answers, tell: tell }),
                    gone: why => {
                        told.stopped(why)
                        void gate.close()
                    },
                }, gate.env)
                try {
                    const { id, resumed } = await thread(program.call, brief, host, told)
                    const { data } = await program.call<{ data: Array<{ hooks: CodexHook[] }> }>("hooks/list", { threadId: id })
                    gate.standing(data.flatMap(one => one.hooks))
                    return conversation({ id: id, resumed: resumed, call: program.call, close: program.close, brief: brief, host: host, gate: gate, told: told, tell: tell, answers: answers })
                } catch (cause) {
                    await program.close()
                    throw cause
                }
            } catch (cause) {
                await gate.close()
                throw cause
            }
        },
    }

    /** The conversation the brief names, gone on with — or a new one. */
    async function thread(call: Call, brief: ConverseBrief, host: ConverseHost, told: ToldT): Promise<{ id: string; resumed: boolean }> {
        const params = {
            model: opts.model,
            cwd: host.cwd,
            // What the hook let through it still asks for, and is told yes. What the hook never saw cannot write, and is asked about here.
            approvalPolicy: "untrusted",
            approvalsReviewer: "user",
            sandbox: "read-only",
            ...(host.tools ? { developerInstructions: brief.instructions } : { baseInstructions: brief.instructions }),
        }
        if (brief.resume !== undefined && brief.before !== START) {
            try {
                const gone = brief.before === undefined
                    ? await call<Thread>("thread/resume", { ...params, threadId: brief.resume })
                    : await call<Thread>("thread/fork", { ...params, threadId: brief.resume, lastTurnId: brief.before })
                told.after(gone.thread.turns.at(-1)?.id ?? null)
                return { id: gone.thread.id, resumed: true }
            } catch (cause) {
                if (!(cause instanceof Error && /no rollout found|thread not found|invalid (session|thread) id/i.test(cause.message))) throw cause
            }
        }
        const begun = await call<Thread>("thread/start", { ...params, ...(host.tools ? {} : { environments: [] }), ...(brief.runs ? { dynamicTools: [RUN] } : {}) })
        return { id: begun.thread.id, resumed: false }
    }
}

type Call = <T>(method: string, params: object) => Promise<T>

type ConversationOpts = {
    id: string
    resumed: boolean
    call: Call
    close(): Promise<void>
    brief: ConverseBrief
    host: ConverseHost
    gate: GateT
    told: ToldT
    tell: ConverseSink
    /** What it asked to run, and is waiting for. */
    answers: Map<string, (answer: ConverseAnswer) => void>
}

function conversation(opts: ConversationOpts): ConverseConversation {
    const { id, call, host, gate, told, tell, answers } = opts
    /** What was said to other models since Codex last had this: told to it with the next message. */
    let missed = opts.brief.past.missed
    /** Messages go one at a time: which turn takes one in depends on the one before. */
    let sent = Promise.resolve()

    /** Say it to the turn it is in, or begin one. Answers with the turn that took it. */
    async function send(said: ConverseSaid): Promise<string> {
        const input = worded(said)
        if (told.turn !== null) {
            try {
                return (await call<{ turnId: string }>("turn/steer", { threadId: id, input: input, expectedTurnId: told.turn })).turnId
            } catch (cause) {
                // It ended as we spoke, so this begins the next. Any other refusal is one.
                if (told.turn !== null) throw cause
            }
        }
        const effort = host.effort()
        const begun = await call<{ turn: { id: string } }>("turn/start", { threadId: id, input: input, summary: "auto", ...(effort !== null ? { effort: effort } : {}), ...(host.tools ? {} : { environments: [] }) })
        return begun.turn.id
    }

    function abandon(): void {
        for (const [step, answer] of answers) answer({ step: step, ok: false, text: "The turn was stopped." })
        answers.clear()
        gate.stop()
    }

    return {
        id: id,
        resumed: opts.resumed,

        async say(said) {
            if (told.gone !== null) throw new Error(`this conversation with Codex is over: ${told.gone}`)
            const whole = caughtUp(said, missed)
            missed = []
            // Codex goes on from the end of a turn, so what is said in the middle of one has no mark.
            const mark = told.turn !== null ? null : told.last ?? (opts.resumed ? null : START)
            tell({ kind: "said", ...(said.ref !== undefined ? { ref: said.ref } : {}), ...(mark !== null ? { mark: mark } : {}) })
            sent = sent.then(() => told.sending(() => send(whole)))
            await sent
        },

        async answer(answer) {
            const waiting = answers.get(answer.step)
            if (!waiting) throw new Error(`Codex is not waiting for an answer to ${answer.step}`)
            answers.delete(answer.step)
            waiting(answer)
        },

        async interrupt() {
            await sent
            const { turn } = told
            if (turn === null) return
            abandon()
            try {
                await call("turn/interrupt", { threadId: id, turnId: turn })
            } catch (cause) {
                // It finished first.
                if (told.turn === turn) throw cause
            }
        },

        // Codex waits on what it runs: there is nothing to ask it that would let it go on.
        background: async () => false,

        async close() {
            abandon()
            await opts.close()
            await gate.close()
        },
    }
}

/** What Codex asks us, and waits to hear. */
async function asks(method: string, params: Params, on: { gate: GateT; answers: Map<string, (answer: ConverseAnswer) => void>; tell: ConverseSink }): Promise<unknown> {
    switch (method) {
        case "item/tool/call": {
            const { code } = params.arguments as { code?: unknown }
            if (params.tool !== RUN.name || typeof code !== "string") return { contentItems: [{ type: "inputText", text: "Nothing was run: it takes { code }, a string of TypeScript." }], success: false }
            const step = crypto.randomUUID()
            const answer = await new Promise<ConverseAnswer>(resolve => {
                on.answers.set(step, resolve)
                on.tell({ kind: "run", step: step, text: code })
            })
            return { contentItems: [{ type: "inputText", text: answer.text }], success: answer.ok }
        }
        case "item/commandExecution/requestApproval":
        case "item/fileChange/requestApproval":
            return { decision: on.gate.passed(params.itemId as string) ? "accept" : "decline" }
        // A tool of the person's own servers: the hook has had its say by now, and one it refused never gets this far.
        case "mcpServer/elicitation/request": {
            const approval = (params._meta as { codex_approval_kind?: string } | null)?.codex_approval_kind === "mcp_tool_call"
            return { action: approval ? "accept" : "decline", content: approval ? {} : null, _meta: null }
        }
        case "item/permissions/requestApproval": return { permissions: {}, scope: "turn" }
        case "item/tool/requestUserInput": return { answers: {} }
    }
    throw new Error(`${method} is not something Axon can answer`)
}

/** A message as Codex takes one: the pictures, then the words about them. */
function worded(said: ConverseSaid): object[] {
    return [
        ...(said.pictures ?? []).map(({ mime, data }) => ({ type: "image", url: `data:${mime};base64,${data}` })),
        ...(said.text !== "" ? [{ type: "text", text: said.text, text_elements: [] }] : []),
    ]
}
