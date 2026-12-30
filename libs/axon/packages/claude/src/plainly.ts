import type { SDKAssistantMessage } from "@anthropic-ai/claude-agent-sdk"

/** What went wrong, where the person can do something about it and Claude's own words assume its own screen. */
const PLAINLY: Readonly<Record<string, string>> = {
    authentication_failed: "Claude is not signed in on this machine. Run `claude` in a terminal and sign in, then try again.",
    oauth_org_not_allowed: "The organisation Claude is signed in to does not allow this. Run `claude` in a terminal to sign in to another.",
}

/** A failure in words for whoever has only our screen — null where Claude's own do. */
export function plainly(error: SDKAssistantMessage["error"]): string | null {
    return error === undefined ? null : PLAINLY[error] ?? null
}
