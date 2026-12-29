/**
 * Questions about a state in, a decision for each out: one of named choices,
 * or a level on a scale, with how sure the model is and the probability it
 * gave every option. A decision model answers in a fraction of the time a
 * chat model takes to write the same answer as text, which is what makes it
 * fit to decide inside a conversational pause.
 */
export interface Decide {
    describe(): {}

    /** A decision for every question asked. */
    decide(asked: Asked): Promise<Decided>
}

export interface Asked {
    /** What the questions are about: prose, or JSON as text. */
    state: string
    /** By id; each answer comes back under the same id. */
    questions: Record<string, Question>
}

/** `type` is "choice" — pick one of `choices` — or "score" — place it on `levels`. */
export interface Question {
    type: string
    /** What is being decided, as the model is told it. */
    instructions: string
    /** A choice's options: id → what choosing it means. */
    choices?: Record<string, string>
    /** A score's levels, lowest first. */
    levels?: string[]
}

export interface Decided {
    answers: Record<string, Answer>
}

/** A choice answers with `choice`, a score with `score` — a position on its levels, 0 at the lowest. */
export interface Answer {
    choice?: string
    score?: f64
    /** How sure the model is, 0..1. */
    confidence: f64
    /** Every option's probability: a choice's ids, or a score's levels by position. */
    probabilities: Record<string, f64>
}
