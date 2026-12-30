import type { CognetUse, KernelAbi } from "@arcforge/types"
import { KERNEL_ABI_VERSION } from "@arcforge/types"
import { defineCognet } from "@arcforge/cognet"
import { Clock, Ticks } from "@arcforge/cognet"
import { Air, type AirBlockEvent } from "@arcforge/air"

/** What TestCognet uses: one model, as raw text — for a blueprint, where the build would have put it. */
export const TEST_USES: Record<string, CognetUse> = {
    main: {
        interface: "chat@1",
        named: "chat@1",
        primary: true,
        methods: { describe: { kind: "describe", params: [] }, request: { kind: "call", params: ["conversation"] }, stream: { kind: "stream", params: ["conversation"] } },
    },
}

/**
 * Minimal complete brain used by core integration tests.
 *
 * A whole loop on raw model access: render the session, stream the reply,
 * speak its text, run its code, and go again until the model hands back.
 */
export function TestCognet() {
    const air = Air()
    let kernel: KernelAbi | null = null

    function syscalls(): KernelAbi {
        if (!kernel) throw new Error("test cognet: wake before load(abi)")
        return kernel
    }

    return defineCognet({
        name: "test",
        version: "1.0.0",
        abi: KERNEL_ABI_VERSION,
        mode: { kind: "invocation" },

        load(abi) {
            kernel = abi
        },

        async wake({ signal }) {
            const abi = syscalls()
            // A FRESH counter per wake, deliberately unlike the host's.
            // The guard below bounds ticks within ONE wake, so this double
            // wants the counter to restart — where a real cognet wants a
            // monotonic world clock across wakes (see cognet/src/ticks.ts).
            const clock = Clock({ emit: abi.emit, ticks: Ticks() })
            let stopped = false

            while (!stopped && !signal.aborted) {
                if (clock.tick >= 8) {
                    const error = new Error("COGNET_MAX_TICKS: test exceeded 8 ticks in one wake") as Error & { code: string }
                    error.code = "COGNET_MAX_TICKS"
                    throw error
                }
                await clock.runTick(async () => {
                    const render = async () => {
                        const base = await abi.base()
                        return air.render({
                            ...(base ? { base } : {}),
                            scope: abi.scope(),
                            history: abi.store.session.get(),
                        })
                    }

                    const messages = await clock.runPhase("build", render)

                    // Text is spoken as it arrives, code is run as soon as it
                    // is whole, and the turn is over when the model says so
                    // having spoken and done nothing.
                    const done = await clock.runPhase("invoke", async () => {
                        const parser = air.parser()
                        const chunk = { of: crypto.randomUUID() }
                        const reply = { yielded: false, spoke: false, acted: false }
                        // One piece behind: the last of them has to say it is the last.
                        let held: string | null = null
                        const speak = async (final: boolean) => {
                            if (held === null) return
                            await abi.output("cognet:output:text", { channel: "reply", content: held, chunk: { ...chunk, ...(final ? { final: true } : {}) } })
                            held = null
                        }
                        const take = async (events: AirBlockEvent[]) => {
                            for (const event of events) {
                                if (event.type === "text:delta") {
                                    reply.spoke = true
                                    await speak(false)
                                    held = event.content
                                }
                                if (event.type === "text:done") await speak(true)
                                if (event.type === "script:done") {
                                    reply.acted = true
                                    await abi.run(event.content)
                                }
                                if (event.type === "done") reply.yielded = true
                            }
                        }
                        const system = messages.filter(one => one.role === "system").map(one => one.content).join("\n\n")
                        const said = messages.filter(one => one.role !== "system").map(one => ({ role: one.role, text: one.content }))
                        for await (const written of abi.services.stream("main", "stream", { conversation: { system: system, messages: said } })) await take(parser.feed((written as { text: string }).text))
                        await take(parser.flush())
                        return reply.yielded && reply.spoke && !reply.acted
                    })

                    if (done) stopped = true
                })
            }
        },
    })
}
