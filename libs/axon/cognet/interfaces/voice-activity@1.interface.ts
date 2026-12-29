import type { Sound } from "./media"

/**
 * Whether a voice is speaking: sound in, how likely speech is in each short
 * frame of it out. Any rate and any length: the provider converts to the rate
 * its model hears at, and holds what falls short of a frame for the next call.
 *
 * A model of this kind judges each frame by the ones before it — that is how
 * it tells a pause inside a sentence from the end of one — so a stream of
 * calls carries `memory`: pass the last answer's back with the next sound of
 * the same stream, and none to start one. The caller holds the stream; the
 * provider keeps nothing between calls.
 */
export interface VoiceActivity {
    describe(): {}

    /** How likely a voice is in each frame the sound completed, oldest first. */
    detect(heard: Heard): Promise<Activity>
}

export interface Heard {
    /** The stream's next sound, at any rate. */
    sound: Sound
    /** The last answer's `memory`, to go on with its stream; absent to start one. */
    memory?: string
}

export interface Activity {
    /** One probability, 0..1, for each frame completed — none when the sound did not complete one. */
    p: number[]
    /** How long each frame is, ms. */
    frameMs: number
    /** What the next call of this stream hands back. */
    memory: string
}
