/**
 * Bun preload — runs once per worker before any test file.
 *
 * The twin of libs/axon/platform/tests/setup/preload.ts. Both suites boot
 * agents against the same local staging stack and need the same guarantees
 * (daemon up, no ambient API key, a funded TEST_USER), so the setup is the
 * same setup. It is duplicated rather than imported because a preload is
 * wired by PATH in bunfig.toml and reaches its own package's fixtures —
 * exporting one package's test scaffolding to another would make it a
 * published surface.
 *
 * Ensures the local staging daemon is running (db + backend), booting it if
 * this is a cold machine/CI run. Safe to call from multiple workers/packages
 * concurrently — Daemon.connect() is idempotent and race-safe.
 *
 * Tests never mock the backend. Setting AXON_STAGING_MODE=true here makes every
 * AxonCloud() constructed with no explicit baseUrl — including the TUI's
 * Platform().cloud — default to http://localhost:3099 (libs/cloud's
 * Http() reads this same flag the backend itself uses to swap its own
 * storage backend), so no test needs to configure this itself.
 */
import { Repo } from "@arclabs/repo"


/**
 * libs/axon/tui/.env sets AXON_API_KEY for local dev convenience (so a
 * bare `axon` CLI invocation authenticates without a stored profile) —
 * Bun auto-loads it, and libs/cloud's Auth() falls back to it whenever no
 * explicit key/session is passed. Left alone, that silently authenticates
 * every "unauthenticated Platform()" test as whoever that key belongs to.
 * Tests must control their own auth state entirely through Platform()'s
 * store, never an ambient env fallback.
 */
delete process.env.AXON_API_KEY

process.env.AXON_STAGING_MODE = "true"

/**
 * No test run may reach a metered provider.
 *
 * Deleting ambient keys above is not enough: `withAgent()` deliberately SEEDS a
 * profile carrying a real API key so inference resolves over the link, and any
 * fixture whose declared inference fails to bind falls through to that pool
 * rather than failing. Fourteen fixtures declared a mock engine through a
 * config field the runtime had stopped reading, silently resolved against live
 * OpenRouter, and billed a real account on every suite run — for as long as
 * that field only warned.
 *
 * `buildProvider()` refuses anything but mock/ollama while this is set, so
 * reaching the network in a test is a loud error rather than an invoice.
 */
process.env.AXON_NO_NETWORK_INFERENCE = "true"


const repo = Repo()
const { backendUrl } = await repo.daemon.connect()

// Axond's fixtures re-export the platform's seeded user. Resolve its
// published framework version before any test imports that fixture.
const { PUBLISHED_VERSION_ENV } = await import("../../../../platform/tests/setup/framework-version")
process.env[PUBLISHED_VERSION_ENV] ??= await repo.framework.published()

// Stripe test-mode secret key — same one the local staging backend runs
// against. Loaded directly from the backend's own env file rather than
// duplicated here.
if (!process.env.STRIPE_SECRET_KEY) {
    const envFile = Bun.file(`${import.meta.dir}/../../../../../../apps/backend/.env.local`)
    if (await envFile.exists()) {
        const match = (await envFile.text()).match(/^STRIPE_SECRET_KEY=(.+)$/m)
        if (match?.[1]) process.env.STRIPE_SECRET_KEY = match[1].trim()
    }
}

/**
 * Tests that run inference spend TEST_USER's real balance through real
 * billing — with nothing refilling it, repeated runs eventually hit
 * InsufficientFundsError. Top up via the real Stripe test-mode charge flow
 * whenever the balance drops below a floor, so the suite is self-sustaining
 * run over run. Mirrors libs/cloud/tests/setup/preload.ts exactly.
 */
const TOPUP_FLOOR_MINOR = 2_000_00
const TOPUP_AMOUNT_MINOR = 5_000_00

async function ensureFunded(): Promise<void> {
    const { AxonCloud } = await import("@arcforge/cloud")
    const { TEST_USER } = await import("./user")
    const cloud = AxonCloud({ baseUrl: backendUrl, key: TEST_USER.apiKey })

    const balance = await cloud.user.billing.balance()
    if (balance.availableMinor >= TOPUP_FLOOR_MINOR) return

    const { clientSecret } = await cloud.user.billing.cards.add()
    const setupIntentId = clientSecret.split("_secret_")[0]
    const confirmRes = await fetch(`https://api.stripe.com/v1/setup_intents/${setupIntentId}/confirm`, {
        method: "POST",
        headers: {
            authorization: `Basic ${Buffer.from(`${process.env.STRIPE_SECRET_KEY}:`).toString("base64")}`,
            "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ payment_method: "pm_card_visa", client_secret: clientSecret }),
    })
    const confirmed = (await confirmRes.json()) as { status?: string; payment_method?: string }
    if (confirmed.status !== "succeeded" || typeof confirmed.payment_method !== "string") {
        throw new Error(`preload: failed to confirm test setup intent for funding top-up: ${JSON.stringify(confirmed)}`)
    }

    await cloud.user.billing.cards.sync()
    await cloud.user.billing.topup.charge({ amountMinor: TOPUP_AMOUNT_MINOR })
    await cloud.user.billing.cards.remove(confirmed.payment_method).catch(() => { /* best-effort */ })
}

await ensureFunded()
