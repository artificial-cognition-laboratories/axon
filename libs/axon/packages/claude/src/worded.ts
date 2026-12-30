import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk"
import type { ConverseSaid } from "@arcforge/types"

type Content = SDKUserMessage["message"]["content"]

/** The kinds of picture Claude takes. */
const SEEN = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const

/** A message as Claude takes one: the pictures, then the words about them. */
export function worded(said: ConverseSaid): Content {
    if (!said.pictures?.length) return said.text
    return [
        ...said.pictures.map(({ mime, data }) => {
            const kind = SEEN.find(one => one === mime)
            if (!kind) throw new Error(`Claude cannot be shown ${mime}: only PNG, JPEG, WebP and GIF pictures`)
            return { type: "image" as const, source: { type: "base64" as const, media_type: kind, data: data } }
        }),
        ...said.text ? [{ type: "text" as const, text: said.text }] : [],
    ]
}
