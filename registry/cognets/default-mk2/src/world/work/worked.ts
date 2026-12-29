const NONE: Work = { steps: [], stopped: [], over: false, changed: [] }

const CHANGES = new Set(["file:write", "file:patch"])

/** The turn's work after what was just heard. What came after a turn that ended puts that turn's away. */
export function worked(before: Work | undefined, batches: readonly Batch[]): Work {
    const now = structuredClone(before === undefined || before.over ? NONE : before)
    now.stopped = []
    for (const batch of batches) {
        for (const one of batch.happened) {
            if (one.kind === "step") began(now, one)
            if (one.kind === "result") now.steps = now.steps.map(step => step.id === one.step ? { ...step, state: one.ok ? "done" : "failed" } : step)
            if (one.kind === "ended") end(now)
            else now.over = false
        }
        if (batch.gone) end(now)
    }
    return now
}

function began(now: Work, one: Batch["happened"][number]): void {
    now.steps.push({ id: one.step!, activity: one.activity ?? "", state: "running" })
    if (!CHANGES.has(one.activity ?? "")) return
    const { path } = JSON.parse(one.data!) as { path: string }
    if (!now.changed.includes(path)) now.changed.push(path)
}

function end(now: Work): void {
    now.stopped.push(...now.steps.filter(step => step.state === "running").map(step => step.id))
    now.steps = now.steps.map(step => step.state === "running" ? { ...step, state: "stopped" } : step)
    now.over = true
}
