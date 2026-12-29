/**
 * @arcforge/claude — Claude, as the person who owns this machine has it.
 *
 * It runs the `claude` they installed, signed in the way they signed it in,
 * through Anthropic's own Agent SDK. Nothing here reads, copies or keeps a
 * credential: whether they are signed in is asked of the program, and signing
 * in is done in it.
 *
 * Used on the supervisor's side only. A package of its own because the SDK is
 * large, and `@arcforge/engines` is installed into every agent.
 */
export { ClaudeProvider } from "./provider"
export { Installed, type InstalledT } from "./installed"
