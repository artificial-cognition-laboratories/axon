import type { AxonKernelEvent } from "@arcforge/types"

/** Kernel telemetry events held in memory for catching up — about fifteen seconds of a continuous mind at 20Hz. */
const KERNEL_WINDOW = 20_000
/** How far past the window it grows before trimming back. */
const KERNEL_SLACK = 2_000
/**
 * The most memory the window's events may hold, by estimate.
 *
 * A count alone bounds nothing: an event that carries a field is thousands
 * of times the size of one that carries a duration. Twenty thousand of
 * Terry's events held about 140MB (measured 2026-10-02), in the agent and
 * again in its supervisor. A mind that writes fields keeps a shorter window —
 * seconds, which is what a reader catching up asks for — and `kernelFloor`
 * says so.
 */
const KERNEL_BYTES = 48 * 1024 * 1024
/** How far past that it grows before trimming back. */
const KERNEL_BYTES_SLACK = 8 * 1024 * 1024

/** KernelWindow — the newest kernel telemetry of one session, bounded by count and by weight. */
export function KernelWindow() {
    const log: AxonKernelEvent[] = []
    /** What each held event weighs, beside it. */
    const weights: number[] = []
    let bytes = 0
    let floor = 0

    return {
        /** The same array for the window's whole life, trimmed in place. */
        log: log,
        /** The first event still held. What came before is on disk. */
        get floor(): number { return floor },
        keep(event: AxonKernelEvent): void {
            const weight = weigh(event.data)
            log.push(event)
            weights.push(weight)
            bytes += weight
            // Trimmed in chunks, not per event: one splice per few thousand
            // commits, or per few megabytes. The newest event always stays.
            if (log.length <= KERNEL_WINDOW + KERNEL_SLACK && bytes <= KERNEL_BYTES + KERNEL_BYTES_SLACK) return
            let drop = Math.max(0, log.length - KERNEL_WINDOW)
            let dropped = 0
            for (let index = 0; index < drop; index++) dropped += weights[index]!
            while (bytes - dropped > KERNEL_BYTES && drop < log.length - 1) dropped += weights[drop++]!
            log.splice(0, drop)
            weights.splice(0, drop)
            bytes -= dropped
            floor = log[0]!.time.seq
        },
    }
}


/**
 * Roughly the bytes a value holds in memory — for bounding a window, never
 * for accounting. A long run of numbers is judged by its length, not walked:
 * a field is the case that matters, and walking it would cost what holding
 * it does.
 */
function weigh(value: unknown): number {
    if (typeof value === "string") return 16 + value.length * 2
    if (typeof value !== "object" || value === null) return 8
    if (ArrayBuffer.isView(value)) return 64 + value.byteLength
    if (Array.isArray(value)) {
        if (value.length > 16 && typeof value[0] === "number") return 16 + value.length * 8
        let total = 16
        for (const item of value) total += weigh(item)
        return total
    }
    let total = 32
    for (const key in value) total += 16 + weigh((value as Record<string, unknown>)[key])
    return total
}
