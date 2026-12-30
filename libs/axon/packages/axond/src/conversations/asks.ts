import type { EscalationHandler } from "@arcforge/platform/build/runtime"

export type Verdict = Awaited<ReturnType<EscalationHandler>>

/** An approval waiting on a person. `id` is what the session log names it with. */
export type Ask = { id: string; agent: string; fn: string; subject: string }

/** Asks — the approvals one agent is waiting on. Everyone talking to it is shown them, and the first answer is the answer. */
export function Asks(opts: { changed(): void }) {
    const waiting = new Map<string, { ask: Ask; settle(verdict: Verdict): void }>()

    return {
        list: (): Ask[] => [...waiting.values()].map(({ ask }) => ask),

        /** Put a question to whoever is there, and wait for as long as they take. */
        put(ask: Ask): Promise<Verdict> {
            return new Promise(settle => {
                waiting.set(ask.id, { ask: ask, settle: settle })
                opts.changed()
            })
        },

        /** False when it is no longer being asked: someone else answered first. */
        answer(id: string, verdict: Verdict): boolean {
            const asked = waiting.get(id)
            if (!asked) return false
            waiting.delete(id)
            asked.settle(verdict)
            opts.changed()
            return true
        },

        /** Nobody is left to ask, or nothing to ask for. */
        refuse(): void {
            for (const { settle } of waiting.values()) settle({ allow: false, always: false })
            waiting.clear()
        },
    }
}

export type AsksT = ReturnType<typeof Asks>
