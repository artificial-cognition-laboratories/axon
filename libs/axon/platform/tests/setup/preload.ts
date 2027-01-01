/**
 * Bun preload — runs once per worker before any test file.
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
import { existsSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll } from "bun:test"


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


/*
 * No test may touch the developer's real store.
 *
 * `storeRoot()` resolves to `~/.axon-dev` for a source build, and any code that
 * constructs `Platform()` without an explicit `store:` lands there. Most tests
 * pass one; the TUI composable tests do not, because they go through
 * `usePlatform()` — which is correct, since it is exactly what the app does.
 *
 * The consequence was real and not theoretical: a theme unit test called
 * `theme.set("test-reset-theme")` and that value was persisted into the
 * developer's own `profile.config.ts`. Pointing the whole suite at a temp root
 * closes it for every call site at once, including ones written later that
 * never think about it.
 *
 * Set before any other import evaluates, so nothing can read the real path
 * first and cache it.
 */
const ownsStore = process.env.AXON_STORE_ROOT === undefined
process.env.AXON_STORE_ROOT ??= join(tmpdir(), `axon-test-store-${process.pid}`)

/**
 * And its own machine daemon. A terminal's agents are run by the daemon, so a test that spawns one
 * through `usePlatform()` would otherwise do it in the developer's.
 */
const ownsDaemon = process.env.AXON_DAEMON_DIR === undefined
process.env.AXON_DAEMON_DIR ??= join(process.env.AXON_STORE_ROOT, "daemon")

/**
 * Whoever made them takes them away. A daemon is detached so that it outlives
 * the terminal that started it, so one a test brought up — any CLI command
 * that needs one does — outlived the suite, and thirty had gathered on one
 * machine. Only by the process that named them: one that was handed them by
 * its parent is not the last to use them. `afterAll` and not the process's
 * own exit, which `bun test` never announces.
 */
afterAll(async () => {
    if (ownsDaemon) await stopDaemon(process.env.AXON_DAEMON_DIR!)
    if (ownsStore) rmSync(process.env.AXON_STORE_ROOT!, { recursive: true, force: true })
})

/** Stop the daemon that lives here, if one does, and wait until it has gone. */
async function stopDaemon(dir: string): Promise<void> {
    // Named here rather than asked of axond, which depends on this package.
    const file = join(dir, "axond.pid")
    if (!existsSync(file)) return
    const pid = Number.parseInt(readFileSync(file, "utf-8"), 10)
    const running = (signal: NodeJS.Signals | 0): boolean => {
        try { return process.kill(pid, signal) } catch (cause) {
            if ((cause as NodeJS.ErrnoException).code === "ESRCH") return false
            throw cause
        }
    }
    if (!running("SIGTERM")) return
    const until = Date.now() + 10_000
    while (running(0)) {
        if (Date.now() > until) throw new Error(`the test daemon (pid ${pid}) did not stop when asked to`)
        await Bun.sleep(20)
    }
}

/**
 * The suite gets its OWN resolved-tree cache, not the developer's.
 *
 * Without this every fixture's install resolves into `~/.axon/cache/trees` and
 * evicts from it: thirteen of twenty-four real entries were rewritten by test
 * runs, against a cap of twenty-four. The cache module's own comment says a
 * test must never be able to evict a developer's real cache, and injection
 * alone never achieved that — nothing in the suite passes a root.
 *
 * A STABLE path rather than a per-run temp dir: the cache is what makes a
 * fixture install cost ~1ms instead of ~370ms, so a fresh one per run would
 * trade this bug for a much slower suite. It survives between runs, and it is
 * safe to delete at any time — a miss just does the install.
 *
 * The cap is raised well past the suite's working set (a full parallel run
 * resolves a dozen-plus distinct trees, while unrelated fixtures hold others
 * live). At the default of 24 a run evicts trees its own concurrent tests are
 * still about to use, and every one of those misses becomes a full install
 * inside a test with a fixed timeout.
 *
 * On disk under the repo's .output, not tmpdir: 96 trees are ~5GB, and on a
 * tmpfs /tmp that filled the box mid-suite (EDQUOT in tree materialize).
 */
process.env.AXON_TREE_CACHE_ROOT ??= join(import.meta.dir, "../../../../../.output/cache/axon-test-tree-cache")
process.env.AXON_TREE_CACHE_MAX ??= "96"

const repo = Repo()

const { backendUrl } = await repo.daemon.connect()
process.env.AXON_API_BASE = backendUrl

// Stripe test-mode secret key — same one the local staging backend runs
// against. Loaded directly from the backend's own env file rather than
// duplicated here.
if (!process.env.STRIPE_SECRET_KEY) {
    // FIVE levels up, not four. This file sits at
    // libs/axon/platform/tests/setup, so four reaches `libs/` and the read
    // silently found nothing — `Bun.file().exists()` is false for a path that
    // was never going to resolve, so the miss looked exactly like "no env file
    // on this machine".
    //
    // It went unnoticed for months because the branch below is skipped while
    // TEST_USER has balance. The day that ran low, every suite in this package
    // died in preload with "Invalid API Key provided: undefined" — which reads
    // as a broken credential rather than a path that was never right.
    const envFile = Bun.file(`${import.meta.dir}/../../../../../apps/backend/.env.local`)
    if (await envFile.exists()) {
        const match = (await envFile.text()).match(/^STRIPE_SECRET_KEY=(.+)$/m)
        if (match?.[1]) process.env.STRIPE_SECRET_KEY = match[1].trim()
    }
    // Loud rather than a silent skip: without this key the funding path below
    // fails with a Stripe error naming the wrong problem.
    if (!process.env.STRIPE_SECRET_KEY) {
        throw new Error(
            "preload: no STRIPE_SECRET_KEY in the environment or apps/backend/.env.local — "
            + "TEST_USER cannot be topped up, and every test that spends balance will fail obscurely.",
        )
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
    await cloud.user.billing.cards.remove(confirmed.payment_method)
}

await ensureFunded()
