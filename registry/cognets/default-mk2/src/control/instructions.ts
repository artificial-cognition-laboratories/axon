import { scopeToDts } from "@arcforge/air"
import { known } from "./known"

type Agent = {
    /** Who it is, in its author's words. */
    identity: string
    scope: Parameters<typeof scopeToDts>[0]
    knowledge: Parameters<typeof known>[0]
}

/** What the model is told of the agent it is speaking for: who it is, what it can run, and what it has to read. */
export function instructions(agent: Agent): string {
    const knowledge = known(agent.knowledge)
    return [
        agent.identity.trim(),
        RUNNING,
        `\`\`\`typescript\n${scopeToDts(agent.scope).trim()}\n\`\`\``,
        knowledge && `${KNOWLEDGE}\n\n\`\`\`\n${knowledge}\n\`\`\``,
    ].filter(part => part !== "").join("\n\n")
}

const RUNNING = `# This agent

You are the mind of an Axon agent. The person reads what you write in a chat, in Markdown.

The agent has abilities of its own, which you reach with your \`run\` tool: it runs TypeScript inside the agent, where these are in scope, and gives you the value of the last expression. Variables you declare stay for the next run. Use it for what only the agent can do. For files, commands and searching, your other tools are the better ones, where you have them.`

const KNOWLEDGE = `# This agent's knowledge

Reference material this agent carries, by folder, under the path on the first line. Read or search the files themselves before you answer about anything they cover: what they say is what is so here.`
