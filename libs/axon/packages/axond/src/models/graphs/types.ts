/** The slice of onnxruntime-node a known graph uses. Local, because the package is optional. */
export type Onnx = {
    Tensor: new (type: string, data: unknown, dims: readonly number[]) => unknown
}

export type Session = {
    run(feeds: Record<string, unknown>): Promise<unknown>
    inputNames?: readonly string[]
    outputNames?: readonly string[]
}

/**
 * A graph family the ONNX adapter knows how to call: recognised by its
 * declared inputs and outputs, never by a file name, and turned from tensors
 * into values a service can take.
 */
export type Graph = {
    name: string
    matches(session: Session): boolean
    transform(onnx: Onnx, session: Session): (input: unknown) => Promise<unknown>
}
