const NEW: Conversation = { id: "", working: false, heard: 0, round: 0, owed: [], taken: [], over: [], broken: [], settled: [], failed: [], held: 0, window: 0 }

/**
 * Where the conversation stands after what was just said and heard.
 *
 * The two arrive on their own clocks: a turn can begin, and even end, before
 * the word that it was asked for has landed. So a message is matched to its
 * turn by its ref, whichever is known of first.
 */
export function stands(before: Conversation | undefined, deliveries: readonly Delivery[], batches: readonly Batch[]): Conversation {
    const now = structuredClone(before ?? NEW)
    now.settled = []
    now.failed = []
    for (const delivery of deliveries) said(now, delivery)
    for (const batch of batches) heard(now, batch)
    now.working = now.owed.length > 0 || now.taken.length > 0
    return now
}

function said(now: Conversation, delivery: Delivery): void {
    if (delivery.outcome !== "said") {
        now[delivery.outcome === "failed" ? "failed" : "settled"].push(...delivery.seqs)
        // Whatever it was said in may be gone: the next is said in one opened for it.
        if (delivery.outcome === "failed") now.id = ""
        return
    }
    if (delivery.opened) now.heard = 0
    now.id = delivery.id
    if (!now.over.includes(delivery.ref)) {
        now.owed.push({ ref: delivery.ref, seqs: delivery.seqs })
        return
    }
    now[now.broken.includes(delivery.ref) ? "failed" : "settled"].push(...delivery.seqs)
    now.over = now.over.filter(ref => ref !== delivery.ref)
    now.broken = now.broken.filter(ref => ref !== delivery.ref)
}

function heard(now: Conversation, batch: Batch): void {
    now.round = batch.round
    now.heard = batch.heard
    for (const one of batch.happened) {
        if (one.kind === "said" && one.ref !== undefined) now.taken.push(one.ref)
        if (one.kind === "usage" && one.usage) Object.assign(now, { held: one.usage.held, window: one.usage.window })
        if (one.kind === "ended") finish(now, now.taken, one.why === "failed")
    }
    // Nothing more will be heard of any of them.
    if (batch.gone) {
        finish(now, now.owed.map(one => one.ref), true)
        now.id = ""
    }
}

/** The turn that took these in is over. */
function finish(now: Conversation, refs: readonly string[], failed: boolean): void {
    const known = now.owed.filter(one => refs.includes(one.ref))
    now[failed ? "failed" : "settled"].push(...known.flatMap(one => one.seqs))
    const early = refs.filter(ref => !known.some(one => one.ref === ref))
    now.over.push(...early)
    if (failed) now.broken.push(...early)
    now.owed = now.owed.filter(one => !known.includes(one))
    now.taken = []
}
