import { describe, expect, test } from "bun:test"
import { PlainReader, type PlainPiece } from "../../../src"

/** The reply, arriving `size` characters at a time, with neighbouring words joined. */
function read(reply: string, size: number): PlainPiece[] {
    const reader = PlainReader()
    const pieces: PlainPiece[] = []
    for (let at = 0; at < reply.length; at += size) pieces.push(...reader.feed(reply.slice(at, at + size)))
    pieces.push(...reader.end())
    return pieces.reduce<PlainPiece[]>((joined, piece) => {
        const last = joined.at(-1)
        if (last && last.kind === piece.kind && piece.kind !== "run") last.text += piece.text
        else joined.push({ ...piece })
        return joined
    }, [])
}

const CASES: Array<[string, string, PlainPiece[]]> = [
    ["plain words", "Hello **there**.\n\n- a < b\n- `x`", [{ kind: "text", text: "Hello **there**.\n\n- a < b\n- `x`" }]],
    ["words, then code", "Looking.\n<run>\nawait go()\n</run>", [{ kind: "text", text: "Looking.\n" }, { kind: "run", text: "await go()", whole: true }]],
    ["nothing after the code", "<run>1</run>\n<result>2</result> It is 2.<run>3</run>", [{ kind: "run", text: "1", whole: true }]],
    ["a tag in a fence is text", "```html\n<run>x</run>\n```\nso", [{ kind: "text", text: "```html\n<run>x</run>\n```\nso" }]],
    ["a tag in backticks is text", "use `<run>` for it", [{ kind: "text", text: "use `<run>` for it" }]],
    ["code naming its own tag", "<run>const a = \"</run>\"; a</run>", [{ kind: "run", text: "const a = \"</run>\"; a", whole: true }]],
    ["code with a fence around it", "<run>\n```ts\nfoo()\n```\n</run>", [{ kind: "run", text: "foo()", whole: true }]],
    ["code cut off", "<run>\nfoo(", [{ kind: "run", text: "foo(", whole: false }]],
    ["a quote the scan cannot follow", "<run>/it's/.test(x)</run>", [{ kind: "run", text: "/it's/.test(x)", whole: true }]],
    ["reasoning left in the reply", "<think>hm\nok</think>Yes", [{ kind: "thinking", text: "hm\nok" }, { kind: "text", text: "Yes" }]],
    ["what only looks like a tag", "a <runner> and <r", [{ kind: "text", text: "a <runner> and <r" }]],
]

describe("a plain reply", () => {
    for (const [name, reply, expected] of CASES) {
        test(name, () => {
            for (const size of [1, 2, 3, 7, reply.length]) expect(read(reply, size)).toEqual(expected)
        })
    }

    test("words are handed on as they arrive", () => {
        expect(PlainReader().feed("Hello there")).toEqual([{ kind: "text", text: "Hello there" }])
    })
})
