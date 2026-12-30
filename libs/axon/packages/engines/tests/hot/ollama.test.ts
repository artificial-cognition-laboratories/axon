import { afterEach, expect, it } from "bun:test"
import { OllamaBackend } from "../../src/ollama/backend"

let server: ReturnType<typeof Bun.serve> | null = null
afterEach(() => { server?.stop(true) })

it("sends a picture beside the words, as Ollama takes one", async () => {
    let sent: { messages?: unknown } = {}
    server = Bun.serve({ port: 0, async fetch(request) {
        sent = await request.json() as typeof sent
        return new Response(`${JSON.stringify({ message: { content: "a cat" }, done: true })}\n`)
    } })
    const ollama = OllamaBackend({ host: `http://localhost:${server.port}`, model: "llava" })
    const said: unknown[] = []
    for await (const delta of ollama.stream({ messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: [{ type: "text", text: "what is this?" }, { type: "image", ref: { uri: "data:image/png;base64,AQID", mime: "image/png" } }] },
    ] })) said.push(delta)
    expect(said).toEqual([{ type: "text:delta", content: "a cat" }])
    expect(sent.messages).toEqual([{ role: "system", content: "Be brief." }, { role: "user", content: "what is this?", images: ["AQID"] }])
})
