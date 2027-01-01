import { spawn, type ChildProcess } from "node:child_process"
import type { Readable } from "node:stream"
import { err } from "@arcforge/err"
import { Jpegs } from "./jpegs"

/** The least time between two pictures, seconds: enough to follow what someone does, and little enough to keep. */
const APART = 0.5
/** What the recorder says when the picker was closed with nothing picked. */
const CANCELLED = "canceled by the user"
/** How long a recorder told to stop is given before it's made to, ms. */
const GRACE_MS = 2_000
/** As much of what went wrong as is kept to be told. */
const TOLD = 4_000

/**
 * The desktop's own picker, then what was picked, as pictures at its full size.
 * One is written only when it differs from the last, however small the change.
 *
 * A shell joins the two because the recorder opens its output by name, which a
 * socket (what a spawned process is given for a pipe) can't be. Nobody left to
 * read the pictures ends both: the next write fails.
 */
const COMMAND = `gpu-screen-recorder -w portal -f 10 -c mkv -k h264 -q very_high -tune performance -keyint 1 -cursor yes -fallback-cpu-encoding yes -ffmpeg-opts 'flush_packets=1;cluster_time_limit=1' -o /dev/stdout \
| ffmpeg -hide_banner -loglevel error -fflags nobuffer -flags low_delay -threads 1 -analyzeduration 0 -fpsprobesize 0 -f matroska -i pipe:0 \
-vf "select='isnan(prev_selected_t)+gte(t-prev_selected_t,${APART})',mpdecimate" -fps_mode passthrough -q:v 3 -f image2pipe -c:v mjpeg -flush_packets 1 pipe:1`

export type CaptureOpts = {
    /** A picture, whole: a JPEG. */
    saw(picture: Buffer): void
    /** It is over, and there will be no more. `cause` when that is a fault. */
    ended(why: "cancelled" | "closed", cause?: unknown): void
    /** What stands in for the recorder, in a test. */
    command?: string
}

export type CaptureT = { /** Take no more, and say nothing of it. */ stop(): void }

/** Capture — one screen or window, chosen in the desktop's own picker, as a run of pictures until it is stopped or goes. */
export function Capture(opts: CaptureOpts): CaptureT {
    if (!opts.command) for (const program of ["gpu-screen-recorder", "ffmpeg"]) {
        if (process.platform !== "linux" || !Bun.which(program)) throw err("SCREEN_NO_RECORDER", { detail: process.platform === "linux" ? `${program} is not installed` : "only a Linux desktop's screen can be shared so far", context: { program: program } })
    }
    // A group of its own, so that both programs can be told to stop.
    const child = spawn("sh", ["-c", opts.command ?? COMMAND], { detached: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, LC_ALL: "C" } })
    let said = ""
    let any = false
    let over = false

    function finish(tell?: () => void): void {
        if (over) return
        over = true
        halt(child)
        tell?.()
    }

    const jpegs = Jpegs(picture => { any = true; if (!over) opts.saw(picture) })
    const { stdout, stderr } = child as { stdout: Readable; stderr: Readable }
    stdout.on("data", (bytes: Buffer) => {
        try { jpegs.take(bytes) } catch (cause) { finish(() => opts.ended("closed", cause)) }
    })
    stderr.on("data", (bytes: Buffer) => { said = (said + bytes.toString()).slice(-TOLD) })
    child.on("error", cause => finish(() => opts.ended("closed", cause)))
    child.on("close", () => finish(() => {
        if (said.includes(CANCELLED)) return opts.ended("cancelled")
        // Once it has been seen, its going is someone closing the window, or ending it from the desktop.
        if (any) return opts.ended("closed")
        opts.ended("closed", err("SCREEN_SHARE_FAILED", { detail: wrong(said), context: { said: said } }))
    }))

    return { stop: () => finish() }
}

/** The line that says what went wrong, among all the recorder prints. */
function wrong(said: string): string {
    const lines = said.split("\n").map(line => line.trim()).filter(Boolean)
    return (lines.find(line => line.startsWith("gsr error:")) ?? lines.at(-1) ?? "the recorder stopped without a word").replace(/^gsr error:\s*/, "")
}

/** Stop every program of it, in its own time if it takes little. */
function halt(child: ChildProcess): void {
    if (child.pid === undefined) return
    const signal = (name: NodeJS.Signals): void => {
        try {
            process.kill(-child.pid!, name)
        } catch (cause) {
            // All of them have gone already, which is what was wanted.
            if ((cause as NodeJS.ErrnoException).code !== "ESRCH") throw cause
        }
    }
    signal("SIGINT")
    const late = setTimeout(() => signal("SIGKILL"), GRACE_MS)
    late.unref()
    child.once("close", () => clearTimeout(late))
}
