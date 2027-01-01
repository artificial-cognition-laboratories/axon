import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs"
import { join } from "node:path"
import { err } from "@arcforge/err"
import { Frame } from "../../project"

/** How a session began: the folder it was in when it was first spoken to, and whether it has been. */
export type SessionOpening = { workspace: string | null; spoken: boolean }

type Asked = {
    /** The agent's project folder. */
    root: string
    session: string
    /** The folder to work in, for a session that has none yet. */
    workspace?: string | undefined
    /** The folder to work in from now on, whichever it had. */
    relocate?: string | undefined
}

/**
 * The folder a session works in. It's settled by the first words said to it: all that follows is
 * about the files there. So taking a session up again, from anywhere, takes it up where it was,
 * and only one nobody has spoken to can be put somewhere else.
 */
export const workplace = {
    /** The folder to start a session in. Undefined when neither its log nor whoever asks says. */
    of({ root, session, workspace, relocate }: Asked): string | undefined {
        const file = join(Frame({ root: root, kind: "agent" }).path("data"), "sessions", `${session}.jsonl`)
        const began = existsSync(file) ? sessionOpening(file) : null
        if (relocate !== undefined && began?.spoken) throw err("SESSION_SETTLED", { detail: "this session has been spoken to, and stays in the folder it was in. Start a new one to work somewhere else", context: { sessionId: session, workspace: began.workspace } })
        const kept = relocate ?? began?.workspace ?? null
        if (kept === null) return workspace
        if (!statSync(kept, { throwIfNoEntry: false })?.isDirectory()) throw err("SESSION_FOLDER_GONE", { detail: `there is no folder ${kept} to work in. Put it back, or start a new session in another`, context: { sessionId: session, workspace: kept } })
        return kept
    },
}

const BOOT = '{"type":"axon:boot:start"'
const WORDS = '{"type":"cognet:stimulus:text"'
const CHUNK = 64 * 1024

/** Read a log up to the first words in it, or no further than `most` bytes. */
export function sessionOpening(file: string, most = Infinity): SessionOpening {
    const fd = openSync(file, "r")
    try {
        const buffer = Buffer.allocUnsafe(CHUNK)
        let workspace: string | null = null
        // What is not yet a whole line is kept as bytes: a letter may be cut in half too.
        let carry: Buffer = Buffer.alloc(0)
        for (let at = 0; at < most;) {
            const bytes = readSync(fd, buffer, 0, Math.min(CHUNK, most - at), at)
            if (bytes === 0) break
            at += bytes
            const held = Buffer.concat([carry, buffer.subarray(0, bytes)])
            const end = held.lastIndexOf(0x0a) + 1
            carry = held.subarray(end)
            for (const line of held.toString("utf-8", 0, end).split("\n")) {
                if (line.startsWith(WORDS)) return { workspace: workspace, spoken: true }
                if (line.startsWith(BOOT)) workspace = (JSON.parse(line) as { data: { workspace?: string } }).data.workspace ?? null
            }
        }
        return { workspace: workspace, spoken: false }
    } finally {
        closeSync(fd)
    }
}
