import type { Sound } from "./media"

/**
 * Words from speech: a stretch of sound in, what was said out. Any rate: the
 * provider converts to the one its model hears at, so a mind sends what its
 * microphone gave.
 *
 * One call per stretch. Streaming recognition — words while they are still
 * being spoken — is a session interface of its own when it exists; a mind
 * that wants early words today sends overlapping windows.
 */
export interface SpeechToText {
    describe(): {}

    /** What was said in the sound — empty text when nothing was. */
    transcribe(sound: Sound): Promise<Transcript>
}

export interface Transcript {
    text: string
}
