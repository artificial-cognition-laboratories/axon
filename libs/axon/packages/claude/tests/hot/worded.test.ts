import { expect, it } from "bun:test"
import { worded } from "../../src/worded"

it("shows the pictures first, then the words, and sends words alone as they are", () => {
    expect(worded({ text: "hi" })).toBe("hi")
    expect(worded({ text: "what is [Image #1]?", pictures: [{ mime: "image/png", data: "AQID" }] })).toEqual([
        { type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } },
        { type: "text", text: "what is [Image #1]?" },
    ])
    expect(worded({ text: "", pictures: [{ mime: "image/png", data: "AQID" }] })).toHaveLength(1)
})

it("refuses a kind of picture Claude does not take", () => {
    expect(() => worded({ text: "", pictures: [{ mime: "image/tiff", data: "AQID" }] })).toThrow("image/tiff")
})
