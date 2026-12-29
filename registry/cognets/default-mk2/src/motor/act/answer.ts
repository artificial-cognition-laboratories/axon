type Result = import("@arcforge/types").AxonRunResult

/** The most of what a run gave back that the model is told. */
const TOLD = 32_000

/** What came of a run, as the model reads it: what it printed, then its value or its failure. */
export function answer(result: Result): { ok: boolean; text: string } {
    const value = result.value === undefined ? [] : [typeof result.value === "string" ? result.value : JSON.stringify(result.value, null, 2)]
    const text = [...result.stdout, ...value, ...(result.error ? [`${result.error.kind}: ${result.error.message}`] : [])].join("\n")
    const told = text.length <= TOLD ? text : `${text.slice(0, TOLD)}\n… ${text.length - TOLD} more characters. Ask for less at a time.`
    return { ok: result.ok, text: told || "It ran, and gave nothing back." }
}
