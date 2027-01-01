import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import type { ConverseSink, ConverseTask } from "@arcforge/types"

/** Tools Claude can wait on, and need not: a command, and a helper. */
const WAITED: ReadonlySet<string> = new Set(["Bash", "Agent", "Task"])

type TasksOpts = {
    tell: ConverseSink
    /** Have Claude stop waiting on everything it waits on now. */
    release(): Promise<boolean>
}

/**
 * Tasks — the commands and helpers Claude has going: those its turn waits on, and those going on
 * beside the conversation.
 *
 * Claude only says a command has started some seconds after it did, and one can be let go only from
 * then on. Asked before that, it is let go as soon as it can be.
 */
export function Tasks(opts: TasksOpts) {
    /** Steps the turn waits on, by id, and whether each can be let go yet. */
    const waited = new Map<string, boolean>()
    let asked = false
    /** What was last told of what is going on beside the conversation. */
    let told = ""

    function count(now: ConverseTask[]): void {
        const said = JSON.stringify(now)
        if (said === told) return
        told = said
        opts.tell({ kind: "background", running: now.length, tasks: now })
    }

    function done(step: string): void {
        waited.delete(step)
        if (waited.size === 0) asked = false
    }

    async function started(step: string): Promise<void> {
        if (!waited.has(step)) return
        waited.set(step, true)
        if (!asked) return
        asked = false
        await opts.release()
    }

    return {
        async hear(message: SDKMessage): Promise<void> {
            if (message.type === "assistant" && message.parent_tool_use_id === null) {
                for (const block of message.message.content) if (block.type === "tool_use" && WAITED.has(block.name)) waited.set(block.id, false)
            } else if (message.type === "user" && message.parent_tool_use_id === null && typeof message.message.content !== "string") {
                for (const block of message.message.content) if (block.type === "tool_result") done(block.tool_use_id)
            } else if (message.type === "result") {
                for (const step of [...waited.keys()]) done(step)
            } else if (message.type === "system" && message.subtype === "background_tasks_changed") {
                count(message.tasks.filter(task => !task.ambient).map(task => ({ id: task.task_id, kind: task.task_type === "local_bash" ? "command" : "helper", about: task.description })))
            } else if (message.type === "system" && message.subtype === "task_started" && message.tool_use_id !== undefined) {
                await started(message.tool_use_id)
            }
        },

        /** Let the turn go on without what it waits on. False when it waits on nothing of the kind. */
        async background(): Promise<boolean> {
            if (waited.size === 0) return false
            if ([...waited.values()].some(can => can)) return opts.release()
            asked = true
            return true
        },

        /** The process is gone, and all of them with it. */
        gone(): void {
            waited.clear()
            asked = false
            count([])
        },
    }
}

export type TasksT = ReturnType<typeof Tasks>
