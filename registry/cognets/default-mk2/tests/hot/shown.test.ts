import { expect, test } from "bun:test"
import { shown } from "../../src/sense/heard/shown"

test("a picture is taken as its bytes, and one that is only pointed at is refused", () => {
    expect(shown({ uri: "data:image/png;base64,AQID", mime: "image/png" })).toEqual({ mime: "image/png", bytes: new Uint8Array([1, 2, 3]) })
    expect(() => shown({ uri: "https://example.com/a.png", mime: "image/png" })).toThrow("has to come whole")
})
