// graphs — ONNX graph families the raw adapter can call with values rather
// than tensors, each recognised by its signature.

import { silero } from "./silero"
import type { Graph, Session } from "./types"

export type { Graph, Onnx, Session } from "./types"

/** Every known family. A graph matching none stays a raw tensor call. */
export const GRAPHS: readonly Graph[] = [silero]

/** The family this session is, or null. */
export function known(session: Session): Graph | null {
    return GRAPHS.find(graph => graph.matches(session)) ?? null
}
