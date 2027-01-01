const NEW: Conversation = { id: "", working: false, own: false, background: 0, expecting: false, heard: 0, round: 0, owed: [], taken: [], read: [], over: [], broken: [], settled: [], failed: [], held: 0, window: 0 }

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
    now.read = []
    for (const delivery of deliveries) said(now, delivery)
    for (const batch of batches) heard(now, batch)
    now.working = now.owed.length > 0 || now.taken.length > 0 || now.own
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
        // The model may say it has read it before it is known to have been said.
        if (now.taken.includes(delivery.ref)) now.read.push(...delivery.seqs)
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
        if (one.kind === "said" && one.ref !== undefined) {
            now.taken.push(one.ref)
            now.read.push(...now.owed.filter(owed => owed.ref === one.ref).flatMap(owed => owed.seqs))
        }
        if (one.kind === "usage" && one.usage) Object.assign(now, { held: one.usage.held, window: one.usage.window })
        if (one.kind === "began") now.own = true
        if (one.kind === "background") {
            now.background = one.running ?? 0
            now.expecting ||= now.background > 0
        }
        if (one.kind !== "ended") continue
        finish(now, now.taken, one.why === "failed")
        now.own = false
        now.expecting = now.background > 0
    }
    // Nothing more will be heard of any of them.
    if (batch.gone) {
        finish(now, now.owed.map(one => one.ref), true)
        Object.assign(now, { id: "", own: false, background: 0, expecting: false })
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
