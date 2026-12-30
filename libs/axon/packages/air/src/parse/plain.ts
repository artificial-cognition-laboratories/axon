import { findCloseTagOutsideStrings } from "./scan"

/** What a model writing plainly is told of the one block it has. Beside the reader that holds it to it. */
export const PLAIN_CONTRACT = `# How to act

Write your reply as ordinary Markdown: the person reads it as you write it.

To run code in the agent, write it between tags, on its own, and then stop writing:

<run>
await someFunction()
</run>

The value of its last expression comes back to you in a <result>, and you go on from there. The same goes for its error, if it fails. One <run> at a time: anything you write after it is thrown away, because you have not seen the result yet. Never write a <result> yourself, and do not put <run> inside a code fence: there it is only text.

A reply with no <run> in it ends your turn. So do not say what you are about to do and leave it there: say it and run it, in the same reply.`

/** A piece of a plain reply, in the order it was written. */
export type PlainPiece =
    | { kind: "text" | "thinking"; text: string }
    /** Code to run. `whole` is false for a reply that ended inside it. */
    | { kind: "run"; text: string; whole: boolean }

type Inside = "text" | "thinking" | "run"

/** An opening tag, whole — and the beginning of one, at the end of what has arrived. */
const OPENING = /^<(run|think|thinking)(\s[^>]*)?>/
const PARTIAL = /^<(r|ru|run|t|th|thi|thin|think|thinki|thinkin|thinking)?$|^<(run|think|thinking)\s[^>]*$/
const CLOSING = /<\/think(ing)?>/
const LONGEST_CLOSING = "</thinking>".length

/**
 * PlainReader — a reply that is Markdown, with at most one thing to run.
 *
 * For a model that is had a conversation with rather than one whose whole
 * reply is a program: nothing it writes can be lost for want of a tag around
 * it. The words are handed on as they arrive; only what might be the start of
 * a tag waits. Tags inside code — a fence, or a pair of backticks — are text.
 *
 * What follows the first thing to run is dropped: it was written without
 * knowing the result. One reader per reply. With `runs` false there is
 * nothing to run, for a model that asks another way: a `<run>` is then text.
 */
export function PlainReader(opts: { runs: boolean } = { runs: true }) {
    let inside: Inside = "text"
    let buffer = ""
    let over = false
    let fenced = false
    let ticked = false
    let lineStart = true

    /** Words up to the next tag, or to what may become one. True when a tag was opened. */
    function words(pieces: PlainPiece[], final: boolean): boolean {
        let at = 0
        const give = (): void => {
            if (at > 0) pieces.push({ kind: "text", text: buffer.slice(0, at) })
        }
        while (at < buffer.length) {
            const char = buffer[at]!
            if (char === "`" && lineStart) {
                const rest = buffer.slice(at, at + 3)
                if (rest === "```") {
                    fenced = !fenced
                    lineStart = false
                    at += 3
                    continue
                }
                if (!final && "```".startsWith(rest) && at + rest.length === buffer.length) break
            }
            if (char === "`" && !fenced) ticked = !ticked
            if (char === "<" && !fenced && !ticked) {
                const rest = buffer.slice(at)
                const opened = rest.match(OPENING)
                if (opened && (opts.runs || opened[1] !== "run")) {
                    give()
                    inside = opened[1] === "run" ? "run" : "thinking"
                    buffer = rest.slice(opened[0].length)
                    return true
                }
                if (!final && PARTIAL.test(rest)) break
            }
            if (char === "\n") {
                lineStart = true
                ticked = false
            } else if (char !== " " && char !== "\t") lineStart = false
            at++
        }
        give()
        buffer = buffer.slice(at)
        return false
    }

    /** Reasoning a provider left in the reply. True when it closed. */
    function thought(pieces: PlainPiece[], final: boolean): boolean {
        const closed = buffer.match(CLOSING)
        const upTo = closed ? closed.index! : final ? buffer.length : Math.max(0, buffer.length - LONGEST_CLOSING)
        if (upTo > 0) pieces.push({ kind: "thinking", text: buffer.slice(0, upTo) })
        buffer = buffer.slice(closed ? upTo + closed[0].length : upTo)
        if (closed) inside = "text"
        return closed !== null
    }

    function code(pieces: PlainPiece[], final: boolean): void {
        // A quote the scan misreads would hide the tag to the end: then the last one there is counts.
        const quoted = findCloseTagOutsideStrings(buffer, "</run>")
        const at = quoted !== -1 || !final ? quoted : buffer.lastIndexOf("</run>")
        if (at === -1 && !final) return
        pieces.push({ kind: "run", text: unfenced(at === -1 ? buffer : buffer.slice(0, at)), whole: at !== -1 })
        buffer = ""
        over = true
    }

    function read(final: boolean): PlainPiece[] {
        const pieces: PlainPiece[] = []
        while (!over) {
            if (inside === "run") {
                code(pieces, final)
                break
            }
            if (!(inside === "text" ? words(pieces, final) : thought(pieces, final))) break
        }
        return pieces
    }

    return {
        feed(chunk: string): PlainPiece[] {
            if (over) return []
            buffer += chunk
            return read(false)
        },
        /** The reply is over: what was held back is all there is. */
        end: (): PlainPiece[] => over ? [] : read(true),
    }
}

/** Code without the fence some models put around it. */
function unfenced(text: string): string {
    const found = text.trim().match(/^```[\w-]*\n([\s\S]*?)\n?```$/)
    return (found ? found[1]! : text).trim()
}
