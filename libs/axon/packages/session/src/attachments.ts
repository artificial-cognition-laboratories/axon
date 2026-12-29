import { randomUUID } from "node:crypto"
import { home } from "./home"
import { extensionOf } from "./media"

/** Something put in with a message, kept as a file. */
export type Attachment = { path: string; mime: string; bytes: number; /** For what is listened to or watched, when it is known. */ durationMs: number | null }

/** The words of one message as the agent was given them, when they were sent, and what came with them. */
export type Attached = { at: number; words: string; attachments: Attachment[] }

/**
 * Attachments — what a person put in with their messages, kept beside the
 * session's log.
 *
 * Not Media: that is a window on recent sensation, dropped as it fills. This
 * is part of the conversation, as the words are, so it is kept for as long as
 * they are and goes only when they do.
 *
 * Each is found again by the words it was sent with, since the log is written
 * by the agent's own process and says nothing of files.
 */
export function Attachments(opts: { root: string; sessionId: string }) {
    const files = home.data.attachments

    return {
        /** Keep one. It belongs to no message until `sent` says which. */
        async keep(input: { bytes: Uint8Array; mime: string; durationMs: number | null }): Promise<Attachment> {
            const file = files.file(opts.root, opts.sessionId, `${randomUUID()}.${extensionOf(input.mime)}`)
            await home.data.media.write(file, input.bytes)
            return { path: file, mime: input.mime, bytes: input.bytes.byteLength, durationMs: input.durationMs }
        },

        /** Say which message these went with. */
        sent: (message: Attached): Promise<void> => files.record(opts.root, opts.sessionId, message),

        /** Every message that had something with it, oldest first. */
        list: (): Promise<Attached[]> => files.read(opts.root, opts.sessionId),

        /** Give another session its own copy, as a fork needs: deleting one must not empty the other. */
        copy: (sessionId: string): Promise<void> => files.copy(opts.root, opts.sessionId, sessionId),
    }
}

export type AttachmentsT = ReturnType<typeof Attachments>
