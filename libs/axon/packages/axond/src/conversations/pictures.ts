import { Attachments } from "@arcforge/session"
import type { Message } from "@arcforge/platform/build/runtime"

/**
 * Keep the pictures put in with a message beside the log it goes into, so whoever opens the
 * session sees them: the log has only the words. Done before it is said, or a reader hears the
 * words and finds nothing with them.
 */
export async function keep(input: { dataRoot: string; session: string; message: Message }): Promise<void> {
    const { content, stimuli } = input.message
    const pictures = stimuli.flatMap(stimulus => {
        if (stimulus.type !== "cognet:stimulus:visual") return []
        const whole = /^data:([^;,]+)[^,]*;base64,(.*)$/s.exec(stimulus.data.ref?.uri ?? "")
        return whole ? [{ mime: whole[1]!, bytes: Buffer.from(whole[2]!, "base64") }] : []
    })
    const words = content.at(-1)
    if (pictures.length === 0 || words === undefined) return
    const at = Date.now()
    const attachments = Attachments({ root: input.dataRoot, sessionId: input.session })
    const kept = await Promise.all(pictures.map(({ mime, bytes }) => attachments.keep({ bytes: bytes, mime: mime, durationMs: null })))
    await attachments.sent({ at: at, words: words.trim(), attachments: kept })
}
