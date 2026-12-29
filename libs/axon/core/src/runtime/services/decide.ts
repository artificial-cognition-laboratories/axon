import { err } from "@arcforge/err"

/** One question as `decide@1` asks it: a choice between named options, or a level on a scale. */
type Question = { type: "choice"; instructions: string; choices: Record<string, string> } | { type: "score"; instructions: string; levels: string[] }

/**
 * Decide — `decide@1`'s values to a decision model's own shapes, and back.
 *
 * The interface names what a question is (`choices` for a choice, `levels`
 * for a score); the model takes both as `criteria`. Answers come back as the
 * interface states them: the choice or the score, how sure the model was, and
 * the probability of every option. Anything else in either direction is
 * refused here, at the seam, so a cognet never reads a half-answer.
 */
export const decide = {
    /** The asked questions in the model's shape, after checking each is one. */
    out(name: string, asked: unknown): { state: string; questions: Record<string, unknown> } {
        const given = asked as { state?: unknown; questions?: unknown } | null
        if (typeof given?.state !== "string" || typeof given.questions !== "object" || given.questions === null) throw invalid(name, "decide takes { state, questions }")
        const questions = Object.entries(given.questions as Record<string, unknown>)
        if (questions.length === 0) throw invalid(name, "decide asks at least one question")
        return { state: given.state, questions: Object.fromEntries(questions.map(([id, one]) => [id, question(name, id, one)])) }
    },

    /** The model's answers as `decide@1` gives them. */
    in(name: string, asked: Record<string, unknown>, answered: unknown): { answers: Record<string, unknown> } {
        const answers = (answered as { answers?: Record<string, unknown> } | null)?.answers
        if (!answers) throw failed(name, "answered without answers")
        return { answers: Object.fromEntries(Object.keys(asked).map(id => [id, answer(name, id, answers[id])])) }
    },
}

function question(name: string, id: string, one: unknown): unknown {
    const q = one as Partial<{ type: string; instructions: string; choices: unknown; levels: unknown }> | null
    if (typeof q?.instructions !== "string" || q.instructions === "") throw invalid(name, `question "${id}" has no instructions`)
    if (q.type === "choice") {
        const choices = q.choices as Record<string, unknown> | undefined
        if (!choices || Object.keys(choices).length < 2 || Object.values(choices).some(text => typeof text !== "string")) throw invalid(name, `choice "${id}" needs two or more choices, each a description`)
        return { type: "choice", instructions: q.instructions, criteria: choices } satisfies Record<string, unknown>
    }
    if (q.type === "score") {
        if (!Array.isArray(q.levels) || q.levels.length < 2 || q.levels.some(level => typeof level !== "string")) throw invalid(name, `score "${id}" needs two or more levels, lowest first`)
        return { type: "score", instructions: q.instructions, criteria: q.levels }
    }
    throw invalid(name, `question "${id}" is a ${String(q.type)}; decide asks a choice or a score`)
}

function answer(name: string, id: string, one: unknown): unknown {
    const a = one as { type?: unknown; choice?: unknown; score?: unknown; confidence?: unknown; probabilities?: unknown } | undefined
    if (!a) throw failed(name, `left "${id}" unanswered`)
    const probabilities = a.probabilities as Record<string, unknown> | undefined
    if (typeof a.confidence !== "number" || !probabilities || Object.values(probabilities).some(p => typeof p !== "number")) throw failed(name, `answered "${id}" without confidence and probabilities`)
    if (a.type === "choice" && typeof a.choice === "string") return { choice: a.choice, confidence: a.confidence, probabilities: probabilities }
    if (a.type === "score" && typeof a.score === "number") return { score: a.score, confidence: a.confidence, probabilities: probabilities }
    throw failed(name, `answered "${id}" as neither a choice nor a score`)
}

function invalid(name: string, detail: string) {
    return err("SERVICE_INVALID", { detail: `${name}: ${detail}` })
}

function failed(name: string, detail: string) {
    return err("SERVICE_FAILED", { detail: `${name} ${detail}` })
}
