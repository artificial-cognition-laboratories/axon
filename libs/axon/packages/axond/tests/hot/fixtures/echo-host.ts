// A stand-in model host: echoes, fails on request, or exits — what a Link must survive.
import { err } from "@arcforge/err"
import { fault } from "../../../src/models/fault"

process.on("message", (request: { id: number; op: string; input?: unknown }) => {
    const input = request.input as { exit?: boolean; fail?: boolean; samples?: Float32Array } | undefined
    if (input?.exit) process.exit(3)
    if (input?.fail) return process.send!({ id: request.id, ok: false, fault: fault.of(err("MODEL_INPUT_INVALID", { detail: "refused" })) })
    process.send!({ id: request.id, ok: true, value: input?.samples ? input.samples.length : request.op })
})
