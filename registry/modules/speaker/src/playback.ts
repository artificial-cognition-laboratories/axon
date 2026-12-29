import type { PcmFormat } from "./formats"

/**
 * One sound going out: a player process whose stdin is the sound. Written to
 * as chunks arrive, so the chunks of one output play back to back with no gap
 * — a new process per chunk would put its startup between every two of them.
 */
export type Playback = {
    readonly format: PcmFormat
    readonly done: Promise<{ ok: boolean; exitCode: number; said: string }>
    write(pcm: Uint8Array): void
    /** No more is coming: it plays out what it has, then exits. */
    end(): void
    /** Silenced now. */
    stop(): void
}

export function open(format: PcmFormat, device: string): Playback {
    const command = player()
    const child = Bun.spawn([command, ...args(command, format, device)], {
        stdin: "pipe",
        stdout: "ignore",
        stderr: "pipe",
    })
    // Read whole, so a backend that fills stderr cannot block, and its
    // complaint is what a failure carries.
    const said = new Response(child.stderr as ReadableStream<Uint8Array>).text()
    let ended = false

    return {
        format: format,
        done: child.exited.then(async exitCode => ({ ok: exitCode === 0, exitCode: exitCode, said: (await said).trim() })),
        write(pcm) {
            if (!ended) child.stdin.write(pcm)
        },
        end() {
            if (ended) return
            ended = true
            child.stdin.end()
        },
        stop() {
            ended = true
            child.kill("SIGTERM")
            const escalate = setTimeout(() => child.kill("SIGKILL"), 300)
            void child.exited.then(() => clearTimeout(escalate))
        },
    }
}

function player(): "aplay" | "ffplay" {
    if (process.platform === "linux" && Bun.which("aplay")) return "aplay"
    if (Bun.which("ffplay")) return "ffplay"
    throw new Error("no audio playback backend found — install aplay (Linux) or ffplay")
}

/**
 * aplay's own buffer, in microseconds: 40 ms in 10 ms periods. Its default is
 * 500 ms in 125 ms periods, and a sound waits for a period before it plays —
 * 200 ms of sound took 307 ms start to end on the default and 246–270 ms on
 * this (measured, PipeWire's ALSA plugin). A voice answering someone hears
 * every one of those milliseconds; whole clips are written at once, so the
 * small buffer is never waiting on the writer.
 */
const BUFFER = { time: 40_000, period: 10_000 }

function args(command: "aplay" | "ffplay", format: PcmFormat, device: string): string[] {
    const rate = String(format.rate)
    const channels = String(format.channels)
    if (command === "aplay") return ["-t", "raw", "-f", "S16_LE", "-r", rate, "-c", channels, `--buffer-time=${BUFFER.time}`, `--period-time=${BUFFER.period}`, ...(device !== "default" ? ["-D", device] : []), "-q", "-"]
    return ["-nodisp", "-autoexit", "-loglevel", "error", "-f", "s16le", "-ar", rate, "-ac", channels, "-i", "pipe:0"]
}
