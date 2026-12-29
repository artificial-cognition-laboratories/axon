/**
 * Timer — runs one operation enough times to be believed, and says how long it took.
 *
 * Warms first so the JIT has compiled the loop being measured, then runs until both
 * a minimum count and a minimum wall time are met: a 40µs op needs thousands of runs
 * to give a stable p95, a 400ms op needs a handful. Synchronous and async work are
 * timed the same way; an await per run is part of what an async caller pays.
 */
export function Timer(opts: { warmup: number; minRuns: number; minMs: number; maxRuns: number }) {
    return {
        async time(run: () => unknown): Promise<Timing> {
            for (let i = 0; i < opts.warmup; i++) await run()

            const samples: number[] = []
            const started = Bun.nanoseconds()
            while (samples.length < opts.maxRuns) {
                const before = Bun.nanoseconds()
                await run()
                samples.push((Bun.nanoseconds() - before) / 1e6)
                const elapsed = (Bun.nanoseconds() - started) / 1e6
                if (samples.length >= opts.minRuns && elapsed >= opts.minMs) break
            }

            samples.sort((a, b) => a - b)
            return {
                runs: samples.length,
                p50: quantile(samples, 0.5),
                p95: quantile(samples, 0.95),
                min: samples[0]!,
            }
        },
    }
}

export type TimerHandle = ReturnType<typeof Timer>

/** Milliseconds. */
export type Timing = { runs: number; p50: number; p95: number; min: number }

function quantile(sorted: readonly number[], q: number): number {
    return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!
}
