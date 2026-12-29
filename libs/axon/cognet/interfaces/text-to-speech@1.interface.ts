import type { Sound } from "./media"

/**
 * A voice: text in, the sound of it being said out, at the provider's own
 * rate — `Sound` says which.
 */
export interface TextToSpeech {
    describe(): {}

    /** `text`, spoken. Empty text is refused: there is nothing to say. */
    speak(utterance: Utterance): Promise<Sound>
}

export interface Utterance {
    text: string
    /**
     * A voice the provider knows by this name. Absent: its default. A name it
     * does not know is an error that lists the ones it does — never a quiet
     * fallback to another voice.
     */
    voice?: string
}
