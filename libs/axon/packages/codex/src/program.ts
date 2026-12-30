/** Long enough for a slow disk, short enough that a boot is not held by a program that hangs. */
const START_MS = 15_000

/** How long it has to put itself away before it is made to. */
const CLOSE_MS = 3_000

/** As much of what it last complained of as is worth passing on. */
const COMPLAINT = 600

type Params = Readonly<Record<string, unknown>>

type ProgramOpts = {
    command: string[]
    env: Record<string, string | undefined>
    on: {
        /** Something happened. */
        note(method: string, params: Params): void
        /** It asks us something, and waits. */
        request(method: string, params: Params): Promise<unknown>
        /** It ended by itself, and why as far as it said. */
        gone(why: string): void
    }
}

type Waiting = { resolve: (value: never) => void; reject: (cause: Error) => void }

/** Program — a running `codex app-server`, spoken to in JSON, a line each way. */
export async function Program(opts: ProgramOpts) {
    const running = Bun.spawn(opts.command, { env: opts.env, stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true })
    const waiting = new Map<number, Waiting>()
    let asked = 0
    let closing = false
    let over: string | null = null
    let complaint = ""

    function send(message: object): void {
        running.stdin.write(`${JSON.stringify(message)}\n`)
        void running.stdin.flush()
    }

    async function answered(id: unknown, method: string, params: Params): Promise<void> {
        try {
            send({ id: id, result: await opts.on.request(method, params) })
        } catch (cause) {
            send({ id: id, error: { code: -32_000, message: cause instanceof Error ? cause.message : String(cause) } })
        }
    }

    function hear(line: string): void {
        const message = JSON.parse(line) as { id?: number; method?: string; params?: Params; result?: unknown; error?: { message: string } }
        if (message.method !== undefined) {
            if (message.id === undefined) opts.on.note(message.method, message.params ?? {})
            else void answered(message.id, message.method, message.params ?? {})
            return
        }
        const one = waiting.get(message.id!)
        if (!one) return
        waiting.delete(message.id!)
        if (message.error) one.reject(new Error(message.error.message))
        else one.resolve(message.result as never)
    }

    async function listen(): Promise<void> {
        const held: string[] = []
        for await (const chunk of running.stdout.pipeThrough(new TextDecoderStream())) {
            const lines = chunk.split("\n")
            if (lines.length === 1) {
                held.push(chunk)
                continue
            }
            hear(held.splice(0).join("") + lines[0]!)
            for (const line of lines.slice(1, -1)) hear(line)
            held.push(lines.at(-1)!)
        }
    }

    async function complaints(): Promise<void> {
        for await (const chunk of running.stderr.pipeThrough(new TextDecoderStream())) complaint = (complaint + chunk).slice(-COMPLAINT)
    }

    async function watch(): Promise<void> {
        const [heard] = await Promise.allSettled([listen(), complaints()])
        running.kill()
        await running.exited
        over = heard?.status === "rejected" ? `Codex said something that could not be read: ${heard.reason}` : `Codex stopped${complaint.trim() ? `: ${Bun.stripANSI(complaint).trim()}` : " without saying why"}`
        for (const one of waiting.values()) one.reject(new Error(over))
        waiting.clear()
        if (!closing) opts.on.gone(over)
    }

    function call<T>(method: string, params: object): Promise<T> {
        if (over !== null) return Promise.reject(new Error(over))
        const id = ++asked
        return new Promise<T>((resolve, reject) => {
            waiting.set(id, { resolve: resolve, reject: reject })
            send({ id: id, method: method, params: params })
        })
    }

    /** Over once it has let go of the conversation: until then no other process can open it. */
    async function close(): Promise<void> {
        closing = true
        running.kill()
        const stuck = setTimeout(() => running.kill("SIGKILL"), CLOSE_MS)
        await running.exited
        clearTimeout(stuck)
    }

    void watch()
    const slow = setTimeout(() => {
        complaint = `it did not answer within ${START_MS / 1000} seconds of being started`
        running.kill()
    }, START_MS)
    try {
        await call("initialize", { clientInfo: { name: "axon", title: "Axon", version: "1" }, capabilities: { experimentalApi: true, requestAttestation: false } })
    } catch (cause) {
        await close()
        throw cause
    } finally {
        clearTimeout(slow)
    }
    send({ method: "initialized" })

    return { call: call, close: close }
}

export type ProgramT = Awaited<ReturnType<typeof Program>>
