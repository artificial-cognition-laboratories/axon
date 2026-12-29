import { err, type AxonError } from "@arcforge/err"
import { fault } from "../fault"
import type { Ask, Response } from "./protocol"

/**
 * Link — one hosted weight's process, and requests to it matched to their
 * answers by id.
 *
 * A process that exits BREAKS the link: every request waiting on it rejects,
 * and so does every later one. A weight whose process is gone fails each call
 * loudly, rather than waiting on an answer that cannot come.
 */
export function Link(opts: { name: string }) {
    return {
        /** Start the process running `command`, and return the way to ask it. */
        start(command: string[]) {
            let next = 1
            const owed = new Map<number, { resolve(value: unknown): void; reject(cause: AxonError): void }>()
            let broken: AxonError | null = null

            function fail(why: string): void {
                broken ??= err("MODEL_RUN_FAILED", { detail: `the process hosting ${opts.name} ${why}` })
                for (const pending of owed.values()) pending.reject(broken)
                owed.clear()
            }

            const child = Bun.spawn({
                cmd: command,
                stdio: ["ignore", "inherit", "inherit"],
                windowsHide: true,
                serialization: "advanced",
                ipc(response: Response) {
                    const pending = owed.get(response.id)
                    if (!pending) return fail(`answered request ${response.id}, which nothing was waiting on`)
                    owed.delete(response.id)
                    if (response.ok) pending.resolve(response.value)
                    else pending.reject(fault.revive(response.fault))
                },
                onExit: (_process, code, signal) => fail(signal ? `was stopped by ${signal}` : `exited with code ${code}`),
            })
            // The daemon is the only reason it exists: it must not hold the daemon open.
            child.unref()

            return {
                /** Ask the process, and resolve with its answer. */
                send(ask: Ask): Promise<unknown> {
                    if (broken) return Promise.reject(broken)
                    const id = next++
                    return new Promise((resolve, reject) => {
                        owed.set(id, { resolve: resolve, reject: reject })
                        child.send({ ...ask, id: id })
                    })
                },

                /** Stop the process. Calls still waiting reject. */
                stop(): void {
                    fail("was unloaded")
                    child.kill()
                },
            }
        },
    }
}

export type LinkT = ReturnType<typeof Link>
