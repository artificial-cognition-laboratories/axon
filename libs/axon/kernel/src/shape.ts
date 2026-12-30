import { err } from "@arcforge/err"
import type { AxonEngineCall, AxonEntry, AxonRunResult } from "@arcforge/types"

type Shaped = NonNullable<AxonEngineCall["output"]>
type Asked = { content?: string | string[]; output?: Shaped; retries?: number }
type Run = { stream: AsyncGenerator<AxonEntry, void, undefined>; interrupt(): void }

type ShapeOpts<Input extends Asked> = {
    /** A request with nothing asked of its answer. */
    ask(input: Input): Run
    /** Puts the finished value in the log, as what the agent said. */
    give(json: string, input: Input): Promise<unknown>
}

/** What one request is still owed. */
type Owed = { output: Shaped; input: Asked; left: number; wrong: string[]; given: boolean; stop(): void }

/** Attempts after the first, for a caller that names no number. */
const RETRIES = 2
/** The name the value goes by: what the model is told to declare, and what the check reads. */
const DECLARES = /\b(?:const|let|var)\s+result\b/

/**
 * Shape — holds a request to the type its caller asked the answer in.
 *
 * The mind is not told to enforce anything, so none can forget to. The model
 * is asked for the type in the message itself, and answers by running code
 * that declares `result`; the kernel mediates every run, so the code is
 * checked here before it touches anything. A turn that ends without the value
 * is asked again, until the attempts are spent. Then the request throws.
 *
 * One at a time: a run says nothing of which request it is for.
 */
export function Shape<Input extends Asked>(opts: ShapeOpts<Input>) {
    let owed: Owed | null = null
    let last: Promise<void> = Promise.resolve()

    async function* held(input: Input, output: Shaped, run: { stopped: boolean; stop(): void }): AsyncGenerator<AxonEntry, void, undefined> {
        const before = last
        let release = (): void => {}
        last = new Promise(resolve => { release = resolve })
        await before
        const mine: Owed = { output: output, input: input, left: input.retries ?? RETRIES, wrong: [], given: false, stop: () => run.stop() }
        owed = mine
        try {
            let next: Input = { ...input, content: worded(input.content, output.declaration) }
            while (!run.stopped) {
                const inner = opts.ask(next)
                run.stop = () => inner.interrupt()
                yield* inner.stream
                if (mine.given) return
                if (run.stopped || mine.left < 0) break
                // Refused code already cost an attempt; a turn that never tried costs one here.
                if (mine.wrong.length === 0) mine.wrong.push("It never declared `result`.")
                if (mine.left-- <= 0) break
                next = { ...input, stimuli: undefined, content: `You have not given the answer yet. ${asking(output.declaration)}` }
            }
            throw err("OUTPUT_UNSATISFIED", { detail: run.stopped ? "it was stopped before it gave the answer" : mine.wrong.join("\n") })
        } finally {
            owed = null
            release()
        }
    }

    return {
        stream(input: Input): Run {
            const { output } = input
            if (!output) return opts.ask(input)
            const run = { stopped: false, stop: (): void => {} }
            return {
                stream: held(input, output, run),
                interrupt: () => {
                    run.stopped = true
                    run.stop()
                },
            }
        },

        /**
         * Code about to run. Null for code that is not the answer; what is
         * wrong with it, when it is one and does not fit; otherwise the code
         * to run in its place, and what to do with its value.
         */
        admit(code: string): { refused: string } | { code: string; ran(result: AxonRunResult): Promise<void> } | null {
            const mine = owed
            if (!mine || mine.given || !DECLARES.test(code)) return null
            const problems = mine.output.check(code)
            if (problems.length > 0) {
                const told = problems.map(one => one.line === undefined ? one.message : `line ${one.line}: ${one.message}`).join("\n")
                mine.wrong.push(told)
                // Out of attempts: the turn is ended, or it could go on refusing itself for ever.
                if (--mine.left < 0) mine.stop()
                return { refused: `Nothing was run: \`result\` is not what was asked for.\n${told}` }
            }
            return {
                code: `${code}\n;result`,
                async ran(result) {
                    if (!result.ok) return
                    mine.given = true
                    await opts.give(JSON.stringify(result.value), mine.input as Input)
                },
            }
        },
    }
}

function worded(content: string | string[] | undefined, declaration: string): string | string[] {
    if (!Array.isArray(content)) return [...(content === undefined ? [] : [content]), asking(declaration)].join("\n\n")
    return [...content.slice(0, -1), [...content.slice(-1), asking(declaration)].join("\n\n")]
}

function asking(declaration: string): string {
    return [
        "Give the answer as a value: run code in this agent that declares `result`, of this type.",
        `\`\`\`typescript\n${declaration.trim()}\n\`\`\``,
        "Everything it is built from has to be in that one run. It is typechecked before it runs, so no `as` and nothing typed `any`. Use the name `result` for nothing else.",
    ].join("\n\n")
}
