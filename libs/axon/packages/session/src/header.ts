import { createReadStream, createWriteStream } from "node:fs"
import { open, rename, rm } from "node:fs/promises"
import { pipeline } from "node:stream/promises"

/** Line 1 of every session log — what is true of the whole file. */
export type SessionHeader = {
    type: "session:header"
    version: number
    /** Null until the build's scan reports it — see sessions.identify(). */
    agentId: string | null
    sessionId: string
    startedAt: string
    /**
     * A name the user gave this conversation. Absent until they do.
     *
     * On the header rather than in a sidecar index because it is a fact about
     * THIS file: copy the log somewhere else and the name travels with it,
     * which is exactly what a fork needs. An index would have to be rebuilt
     * from the logs anyway, and could disagree with them.
     */
    title?: string
    /**
     * Where this session was forked from, when it was.
     *
     * Written by `sessions.fork()` and never by the runtime. Lineage is
     * recorded at the moment it is free to record — reconstructing it later
     * from timestamps and content would be guesswork, and a fork with no
     * parent is indistinguishable from an ordinary session.
     */
    forkedFrom?: { sessionId: string; at: string }
}

/** Line 1's width, its newline included: what it says, then spaces. */
const WIDTH = 1024
/** As far as a line 1 is looked for: older ones are as long as what they say. */
const FURTHEST = 8 * 1024

/**
 * Line 1 of a session log, the one line of it that changes.
 *
 * It is changed where it stands, in the room kept for it, because a log is
 * held open by the process writing it, which is seldom the one naming it.
 * Putting a changed copy in the file's place left that process appending to a
 * file no one could find: all that was said after a rename was lost.
 */
export const header = {
    /** The line as it is written, newline included, or null when it says more than there is room for. */
    line(head: SessionHeader): string | null {
        const said = JSON.stringify(head)
        const spare = WIDTH - 1 - Buffer.byteLength(said)
        return spare < 0 ? null : `${said}${" ".repeat(spare)}\n`
    },

    /** What line 1 says, and how many bytes it takes. Null for a log that has none. */
    async read(file: string): Promise<{ head: SessionHeader; bytes: number } | null> {
        const handle = await open(file, "r")
        try {
            const buffer = Buffer.alloc(FURTHEST)
            const { bytesRead } = await handle.read(buffer, 0, FURTHEST, 0)
            const newline = buffer.subarray(0, bytesRead).indexOf(0x0a)
            if (newline < 0) return null
            const head = JSON.parse(buffer.toString("utf-8", 0, newline)) as SessionHeader | null
            return head?.type === "session:header" ? { head: head, bytes: newline + 1 } : null
        } catch (cause) {
            if (cause instanceof SyntaxError) return null
            throw cause
        } finally {
            await handle.close()
        }
    },

    /** Whether a line 1 this long is one that can be changed where it stands. */
    roomy(bytes: number): boolean {
        return bytes === WIDTH
    },

    /** Change a roomy line 1, safely while the log is being written. */
    async write(file: string, line: string): Promise<void> {
        const handle = await open(file, "r+")
        try {
            await handle.write(line, 0)
        } finally {
            await handle.close()
        }
    },

    /**
     * Put a log with this line 1 in the place of one whose own took `bytes`.
     * Only for a log nobody has open to write: what they went on to write
     * would be lost. A copy by stream, since a log can be hundreds of megabytes.
     */
    async replace(file: string, line: string, bytes: number): Promise<void> {
        const copy = `${file}.${crypto.randomUUID().slice(0, 8)}.tmp`
        try {
            const to = createWriteStream(copy)
            to.write(line)
            await pipeline(createReadStream(file, { start: bytes }), to)
            await rename(copy, file)
        } catch (cause) {
            await rm(copy, { force: true })
            throw cause
        }
    },
}
