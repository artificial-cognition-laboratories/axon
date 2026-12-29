import { decodeDataUri, parsePcm } from "../../src/formats"
import { open, type Playback } from "../../src/playback"
import { resolveDevice } from "../../src/devices"

/**
 * Plays what the mind says. One sound at a time: a new output silences the
 * one playing — unless it is the next chunk of it (`chunk.of` the same), which
 * is appended to it and plays straight after, with no gap. That is how a mind
 * speaks an opening it had ready and then the rest as it is made. A `cut`
 * chunk stops it wherever it has got to.
 */

type SpeakerOptions = { device?: string }

const SPEAKER = Symbol.for("axon.speaker")
type Running = {
    target: unknown
    stop: () => void
}
const store = globalThis as typeof globalThis & { [SPEAKER]?: Running }

export default defineAxonPlugin(axon => {
    const existing = store[SPEAKER]
    if (existing) {
        existing.target = axon
        return
    }

    const options = axon.modules.all<SpeakerOptions>("speaker")[0] ?? {}
    const selector = options.device ?? "auto"
    const device = resolveDevice(selector)

    let current: { of: string | null; playback: Playback } | null = null
    let closed = false

    if (!device) {
        console.warn(`[speaker] no output device for "${selector}" — agent continues without audio`)
    } else {
        console.log(`[speaker] ${device.name} (${device.id})`)
    }

    const stop = () => {
        closed = true
        current?.playback.stop()
        current = null
    }

    store[SPEAKER] = { target: axon, stop }

    axon.on("cognet:output:audio", async event => {
        if (closed || !device) return

        // The rest withdrawn: stop what is playing of it now, however much of it is left.
        if (event.chunk?.cut) {
            if (current && current.of === event.chunk.of) {
                current.playback.stop()
                current = null
            }
            return
        }

        const format = parsePcm(event.ref.mime)
        if (!format) {
            console.warn(`[speaker] unsupported audio format: ${event.ref.mime}`)
            return
        }

        const pcm = decodeDataUri(event.ref.uri)
        if (!pcm) {
            console.warn("[speaker] audio output is not a base64 data URI")
            return
        }

        if (event.ref.bytes !== undefined && event.ref.bytes !== pcm.byteLength) {
            console.warn(`[speaker] byte count mismatch: declared ${event.ref.bytes}, received ${pcm.byteLength}`)
            return
        }

        if (pcm.byteLength % (format.channels * 2) !== 0) {
            console.warn("[speaker] PCM payload is not aligned to its channel count")
            return
        }

        const of = event.chunk?.of ?? null
        const last = !event.chunk || event.chunk.final === true

        // The next chunk of what is playing: appended, if it is the same sound.
        if (current && of !== null && current.of === of) {
            if (format.rate !== current.playback.format.rate || format.channels !== current.playback.format.channels) {
                console.warn(`[speaker] chunk of ${of} changed format mid-stream: ${event.ref.mime}`)
                return
            }
            current.playback.write(pcm)
            if (last) current.playback.end()
            return
        }

        current?.playback.stop()
        let playing: { of: string | null; playback: Playback }
        try {
            playing = { of: of, playback: open(format, device.id) }
        } catch (cause) {
            console.warn(`[speaker] playback failed: ${cause instanceof Error ? cause.message : String(cause)}`)
            return
        }
        current = playing
        playing.playback.write(pcm)
        if (last) playing.playback.end()

        // Watched, never awaited: the mind's outputs are delivered in order and
        // waited on, so a handler held open until the sound ends holds the mind
        // for as long as it speaks — and a sound in chunks ends only on a chunk
        // a later tick sends, so that tick would never come. `done` resolves,
        // never rejects: a failed player is its exit code.
        void playing.playback.done.then(result => {
            if (!result.ok && !closed && current === playing) console.warn(`[speaker] playback exited with code ${result.exitCode}: ${result.said}`)
            if (current === playing) current = null
        })
    })

    axon.hooks.hook("shutdown:before", () => {
        if (store[SPEAKER]?.target === axon) {
            stop()
            delete store[SPEAKER]
        }
    })
})
