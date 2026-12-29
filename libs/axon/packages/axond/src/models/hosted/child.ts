import { err } from "@arcforge/err"
import type { LoadedWeight, ModelAdapter } from "../adapter"
import { fault } from "../fault"
import { KokoroAdapter } from "../kokoro"
import { Runtimes } from "../runtimes"
import { TransformersAdapter } from "../transformers"
import type { HostedRuntime, Loaded, Request, Response } from "./protocol"

/**
 * A hosted weight's process — holds ONE weight and answers calls against it,
 * one at a time.
 *
 * A process of its own because the runtimes under these weights do their
 * native work on the thread that calls them: in the daemon, Kokoro speaking a
 * sentence held the thread for seconds, and every transcription, every agent's
 * event stream and the dictation meter waited behind it. A thread is not
 * enough — two threads running onnxruntime's addon crash Bun (see
 * vision/offload.ts) — so each weight gets a process, and two weights run at
 * once.
 *
 * Builds the same adapter the daemon would have used, so a hosted weight
 * loads and answers exactly as it would in-process.
 */
const RUNTIMES = {
    kokoro: KokoroAdapter,
    transformers: TransformersAdapter,
} as const satisfies Record<HostedRuntime, (runtimes: ReturnType<typeof Runtimes>) => ModelAdapter>

if (!process.send) throw err("MODEL_LOAD_FAILED", { detail: "the model host was started without an IPC channel" })
const send = process.send.bind(process)

let weight: LoadedWeight | null = null
/** The request being answered; the next waits for it. */
let queue: Promise<unknown> = Promise.resolve()

async function handle(request: Request): Promise<unknown> {
    if (request.op === "load") {
        if (weight) throw err("MODEL_LOAD_FAILED", { detail: "this model host already holds a weight" })
        const loaded = await RUNTIMES[request.runtime](Runtimes({ root: request.root })).load(request.path)
        if (loaded.engine !== "transform" || !loaded.transform) {
            await loaded.unload()
            throw err("MODEL_LOAD_FAILED", { detail: `${request.path} is a ${loaded.engine} weight — only transforms are hosted in a process of their own` })
        }
        weight = loaded
        const facts: Loaded = { bytes: loaded.bytes, ...(loaded.device ? { device: loaded.device } : {}), ...(loaded.deviceNote ? { deviceNote: loaded.deviceNote } : {}) }
        return facts
    }
    if (!weight?.transform) throw err("MODEL_RUN_FAILED", { detail: "this model host holds no weight yet" })
    return weight.transform(request.input)
}

process.on("message", (request: Request) => {
    queue = queue.then(() => handle(request)).then(
        (value): Response => ({ id: request.id, ok: true, value: value }),
        (cause): Response => ({ id: request.id, ok: false, fault: fault.of(cause) }),
    ).then(response => send(response))
})
