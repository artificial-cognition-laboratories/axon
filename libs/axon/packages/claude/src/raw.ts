import { tmpdir } from "node:os"
import { query, type Options, type SDKAssistantMessage, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk"
import { Collect, failure } from "@arcforge/engines"
import type { AxonEngineDriver, AxonEngineMessage, AxonEngineRequest, ConversePicture } from "@arcforge/types"
import type { InstalledT } from "./installed"
import { plainly } from "./plainly"
import { worded } from "./worded"

/**
 * ClaudeRaw — Claude for a mind that keeps its own context: the whole of it
 * in, one reply out. The same program and sign-in as a conversation, with
 * nothing of its own switched on and nothing kept.
 *
 * It starts a process a call, so it answers later than a model reached
 * directly. For a mind that thinks in seconds, not one that reacts in them.
 */
export function ClaudeRaw(opts: { model: string; installed: InstalledT }): AxonEngineDriver {
    return {
        async *stream(req) {
            const collect = Collect({ provider: "claude", model: opts.model })
            const started = Date.now()
            const cancel = new AbortController()
            const abort = (): void => cancel.abort()
            if (req.signal?.aborted) abort()
            req.signal?.addEventListener("abort", abort, { once: true })
            let firstTokenMs: number | undefined
            let failing: SDKAssistantMessage["error"]
            const session = query({ prompt: once(content(req.messages)), options: options(req, cancel) })
            try {
                for await (const message of session) {
                    if (message.type === "assistant") failing = message.error ?? failing
                    if (message.type === "stream_event" && message.event.type === "content_block_delta") {
                        const { delta } = message.event
                        const event = delta.type === "text_delta" ? collect.feed({ type: "text:delta", content: delta.text })
                            : delta.type === "thinking_delta" && delta.thinking !== "" ? collect.feed({ type: "thinking:delta", content: delta.thinking })
                            : null
                        if (event) firstTokenMs ??= Date.now() - started
                        if (event) yield event
                    }
                    if (message.type !== "result") continue
                    // Cut short is an answer, and is said to be: half of one is the mind's to deal with.
                    const cut = failing === "max_output_tokens" || (message.subtype === "success" && message.stop_reason === "max_tokens")
                    if (message.is_error && !cut) throw refused(failing, message.subtype === "success" ? message.result : message.errors.join("\n") || message.subtype)
                    const { input_tokens: fresh, cache_read_input_tokens: read, cache_creation_input_tokens: kept, output_tokens: out } = message.usage
                    const input = fresh + read + kept
                    yield collect.done({
                        ...(req.signal ? { signal: req.signal } : {}),
                        tokens: { in: input, out: out, total: input + out },
                        stopReason: cut ? "length" : "end",
                        ...(firstTokenMs !== undefined ? { firstTokenMs: firstTokenMs } : {}),
                    })
                    return
                }
                throw refused(failing, "Claude stopped without answering")
            } catch (cause) {
                if (req.signal?.aborted) throw failure({ code: "ABORTED", message: "claude: request aborted", retryable: false, provider: "claude", model: opts.model })
                throw cause
            } finally {
                req.signal?.removeEventListener("abort", abort)
                session.close()
            }
        },
    }

    function options(req: AxonEngineRequest, cancel: AbortController): Options {
        const { effort } = req
        return {
            model: opts.model,
            ...(effort !== undefined ? { effort: effort } : {}),
            systemPrompt: req.messages.flatMap(message => message.role === "system" ? [message.content] : []).join("\n\n"),
            pathToClaudeCodeExecutable: opts.installed.required(),
            env: { ...opts.installed.env, ...(req.maxTokens !== undefined ? { CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(req.maxTokens) } : {}) },
            // Nowhere in particular: it is told where it is, and has no business in anyone's project.
            cwd: tmpdir(),
            abortController: cancel,
            includePartialMessages: true,
            persistSession: false,
            settingSources: [],
            tools: [],
            maxTurns: 1,
            canUseTool: async () => ({ behavior: "deny", message: "there are no tools here" }),
        }
    }

    function refused(error: SDKAssistantMessage["error"], said: string): Error {
        const limited = error === "rate_limit" || error === "overloaded" || error === "server_error"
        return failure({
            code: error === "authentication_failed" ? "AUTH" : error === "rate_limit" ? "RATE_LIMIT" : "TRANSPORT",
            message: `claude: ${plainly(error) ?? said}`,
            retryable: limited,
            provider: "claude",
            model: opts.model,
        })
    }
}

/** One message, and nothing after it. */
async function* once(said: SDKUserMessage["message"]["content"]): AsyncGenerator<SDKUserMessage> {
    yield { type: "user", message: { role: "user", content: said }, parent_tool_use_id: null }
}

/** The program takes one message, not a history. A context of several turns is told as one, with who said what. */
function content(messages: readonly AxonEngineMessage[]): SDKUserMessage["message"]["content"] {
    const turns = messages.filter(message => message.role !== "system")
    const pictures: ConversePicture[] = []
    const texts = turns.map(({ content }) => typeof content === "string" ? content : content.map(part => {
        if (part.type === "text") return part.text
        const [, mime, data] = part.ref.uri.match(/^data:([^;]+);base64,(.+)$/s) ?? []
        if (!mime || !data) throw failure({ code: "INVALID_REQUEST", message: "claude: a picture has to come with the request, as data", retryable: false, provider: "claude" })
        pictures.push({ mime: mime, data: data })
        return turns.length > 1 ? `[picture ${pictures.length}]` : ""
    }).join(""))
    const text = turns.length === 1 ? texts[0]! : `${turns.map(({ role }, at) => `<${role}>\n${texts[at]}\n</${role}>`).join("\n\n")}\n\nThe last message above is the one to answer. Write the assistant's next message, and only that.`
    return worded({ text: text, pictures: pictures })
}
