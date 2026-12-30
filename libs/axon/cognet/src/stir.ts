export type StirOpts = {
    /** Ask for a wake. Resolves on admission, never on completion. */
    wake(): Promise<unknown>
    /** Where a refused wake is reported. Nothing is asked for after it. */
    refused(cause: unknown): void
}

/**
 * Stir — what a reactive mind has where a continuous one has its Pulse.
 *
 * The kernel wakes such a mind for what arrives from outside. This wakes it
 * for what comes back to it: work it began has ended, and there is no clock
 * whose next tick would land it.
 */
export function Stir(opts: StirOpts) {
    let started = false

    return {
        start(): void {
            started = true
        },

        /** There is something for a tick to do. */
        now(): void {
            if (!started) return
            // Through a promise so a synchronous refusal is caught too.
            Promise.resolve().then(() => opts.wake()).catch(cause => {
                if (!started) return
                started = false
                opts.refused(cause)
            })
        },

        stop(): void {
            started = false
        },
    }
}

export type StirT = ReturnType<typeof Stir>
