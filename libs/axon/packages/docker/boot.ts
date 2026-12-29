import { Boot } from "./lifecycle"

/**
 * Container entrypoint for a self-hosted Axon agent. Thin: reads the env,
 * calls the Boot orchestrator, and prints a readiness line once the agent is
 * serving. All lifecycle logic lives in Boot/Serve.
 *
 * Env:
 *   AGENT_ROOT   — where the agent's source is (default /agent — what
 *                  `axon bundle --image` copies it to)
 *   PORT         — port to serve on (default 8080)
 */
const AGENT_ROOT = process.env.AGENT_ROOT ?? "/agent"
const PORT = parseInt(process.env.PORT ?? "8080", 10)

try {
    const { port } = await Boot({ agentRoot: AGENT_ROOT, port: PORT })

    // Structural readiness: the port is open only after Axon() fully booted, so
    // this line is reached exactly when the agent is genuinely serving.
    process.stdout.write(`​[boot:complete] port=${port} root=${AGENT_ROOT}\n`)
} catch (err) {
    console.error("[boot] failed to start:", err)
    process.exit(1)
}
