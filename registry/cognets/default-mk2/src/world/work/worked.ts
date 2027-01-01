const NONE: Work = { steps: [], stopped: [], over: false, changed: [] }

const CHANGES = new Set(["file:write", "file:patch"])

/**
 * The turn's work after what was just heard. What came after a turn that ended puts that turn's away — all but
 * what a helper left in the background is still doing.
 */
export function worked(before: Work | undefined, batches: readonly Batch[]): Work {
    const now = structuredClone(before === undefined ? NONE : before.over ? { ...NONE, steps: before.steps.filter(step => step.state === "running") } : before)
    now.stopped = []
    for (const batch of batches) {
        for (const one of batch.happened) {
            if (one.kind === "step") began(now, one)
            if (one.kind === "result") now.steps = now.steps.map(step => step.id === one.step ? { ...step, state: one.ok ? "done" : "failed" } : step)
            if (one.kind === "ended") end(now, one.why === "done")
            else now.over = false
        }
        if (batch.gone) end(now, false)
    }
    return now
}

function began(now: Work, one: Batch["happened"][number]): void {
    now.steps.push({ id: one.step!, activity: one.activity ?? "", state: "running", helper: one.within !== undefined })
    if (!CHANGES.has(one.activity ?? "")) return
    const { path } = JSON.parse(one.data!) as { path: string }
    if (!now.changed.includes(path)) now.changed.push(path)
}

/** A turn that finished did not stop its helpers: one still at work was put in the background. */
function end(now: Work, finished: boolean): void {
    const stops = (step: Work["steps"][number]) => step.state === "running" && !(finished && step.helper)
    now.stopped.push(...now.steps.filter(stops).map(step => step.id))
    now.steps = now.steps.map(step => stops(step) ? { ...step, state: "stopped" } : step)
    now.over = true
}
