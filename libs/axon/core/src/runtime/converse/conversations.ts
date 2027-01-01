import { err } from "@arcforge/err"
import type { AxonConverseDriver, AxonError, ConverseAnswer, ConverseBrief, ConverseCalls, ConverseConversation, ConverseEntry, ConverseHappened, ConverseHost, ConverseSaid, EngineEffort } from "@arcforge/types"
import { Heard, type HeardT } from "./heard"
import { Transcript, type TranscriptT } from "./transcript"

type ConversationsOpts = {
    /** The driver bound NOW — read at each opening, so a model chosen while the agent runs is used from its next turn. */
    driver(): AxonConverseDriver
    host: ConverseHost
    /** Where their transcripts are kept. */
    folder: string
    /** Watch one conversation, opened with this: what is returned is told of everything that happens in it, before the mind is, and with a `said` what was said — how it comes to be recorded. */
    watch(brief: ConverseBrief): (happened: ConverseHappened, said?: ConverseSaid) => void
    /** A conversation that was to be gone on with is no more, and a new one was begun. */
    lost(id: string): void
    /** A transcript could not be written. */
    failed(error: AxonError): void
}

/** What a mind opens one with. What came before is the machine's to supply. */
type Asked = Omit<ConverseBrief, "past">

/** One conversation: the driver's side of it, what it was opened with, and what the mind has yet to hear. */
type Open = { driver: AxonConverseDriver; asked: Asked; conversation: ConverseConversation; transcript: TranscriptT; heard: HeardT; turning: boolean; effort: EngineEffort | null; saying: ConverseSaid | null }

/**
 * Conversations — every conversation one use has open, by id.
 *
 * What a mind reaches through `converse@1`. A mind holds an id and nothing
 * else: its runs come and go, it may be in another process, and the
 * conversation outlasts them all. So what happens is kept here until the mind
 * says it has heard it, and a turn goes on whether or not anyone is asking.
 *
 * The id is ours, and so is the transcript. A model's own store of the
 * conversation is one of possibly several, each under its own id there, so the
 * model can be changed for one that has never heard of the last.
 */
export function Conversations(opts: ConversationsOpts): ConverseCalls & { close(): Promise<void>; /** Let what a turn is waiting on go on beside it. False when no turn waits on anything that can. */ background(): Promise<boolean> } {
    const open = new Map<string, Open>()

    /** Have the model bound now take a conversation up — from its own store where it has one, told of what that lacks. */
    async function begin(asked: Asked, transcript: TranscriptT, heard: HeardT, from: { resume: string; before?: string } | null): Promise<Open> {
        const driver = opts.driver()
        const seat = from ?? (driver.keeps === null ? null : resuming(transcript, driver.keeps))
        const native = await started(driver, asked, transcript, heard, seat)
        // Its own store has lost it, and ours has not: it is told the whole of it instead.
        if (!seat || native.conversation.resumed || transcript.length === 0) return native
        await native.conversation.close()
        return await started(driver, asked, transcript, heard, null)
    }

    async function started(driver: AxonConverseDriver, asked: Asked, transcript: TranscriptT, heard: HeardT, seat: { resume: string; before?: string; missed?: readonly ConverseEntry[] } | null): Promise<Open> {
        const effort = opts.host.effort()
        const missed = seat ? seat.missed ?? [] : [...transcript.standing]
        const brief: ConverseBrief = {
            instructions: asked.instructions,
            ...(asked.runs !== undefined ? { runs: asked.runs } : {}),
            ...(seat ? { resume: seat.resume, ...(seat.before !== undefined ? { before: seat.before } : {}) } : {}),
            past: { entries: () => transcript.standing, missed: missed },
        }
        const watch = opts.watch(brief)
        let one: Open | null = null
        const conversation = await driver.open(brief, opts.host, happened => {
            if (one && happened.kind === "ended") one.turning = false
            if (one && happened.kind === "began") one.turning = true
            const said = happened.kind === "said" && happened.within === undefined ? one?.saying ?? undefined : undefined
            const told = one ? recorded(one, happened) : happened
            if (!told) return
            watch(told, said)
            // Summing up what is old is the machine's business, on the record; the mind goes on as it was.
            if (told.kind === "compacting" || told.kind === "compacted") return
            const { fault: _, ...mind } = told
            heard.add(mind)
        })
        one = { driver: driver, asked: asked, conversation: conversation, transcript: transcript, heard: heard, turning: false, effort: effort, saying: null }
        return one
    }

    /** Put what happened in the transcript. Returned as the mind is to be told it — null when it is not. */
    function recorded(one: Open, happened: ConverseHappened): ConverseHappened | null {
        const { transcript, driver } = one
        const { kind, step = "", text = "", ok = false } = happened
        // A helper of the model's own did it: the model has what came of it, and says what matters.
        if (happened.within !== undefined) return happened
        if (kind === "said" && one.saying) {
            transcript.takenBy(driver.keeps === null ? null : { keeps: driver.keeps, id: one.conversation.id })
            const at = transcript.length
            transcript.add({ kind: "said", text: one.saying.text, ...(one.saying.pictures?.length ? { pictures: one.saying.pictures } : {}) },
                driver.keeps !== null && happened.mark !== undefined ? { keeps: driver.keeps, mark: happened.mark } : undefined)
            one.saying = null
            return { ...happened, mark: String(at) }
        }
        // Another model going on with this reads why it spoke up.
        if (kind === "began") transcript.add({ kind: "said", text: `[${text || "nobody said anything: it went on by itself"}]` })
        if (kind === "text") transcript.add({ kind: "text", text: text })
        if (kind === "run") transcript.add({ kind: "run", step: step, text: text })
        if (kind === "step") transcript.add({ kind: "step", step: step, tool: happened.tool ?? "", ...(happened.data !== undefined ? { data: happened.data } : {}) })
        if (kind === "result") transcript.add({ kind: "result", step: step, ok: ok, text: text })
        if (kind === "ended") {
            transcript.add({ kind: "ended", why: happened.why ?? "done" })
            // The model's own name for the place, which is nobody else's: a mind goes by the marks of what it said.
            const { mark: _, ...told } = happened
            return told
        }
        if (kind === "summary") {
            transcript.add({ kind: "summary", text: text, kept: happened.kept ?? 0 })
            return null
        }
        return happened
    }

    function found(id: string): Open {
        const one = open.get(id)
        if (!one) throw err("CONVERSATION_GONE", { detail: `no conversation ${id} is open here`, context: { id: id } })
        return one
    }

    /**
     * The conversation, held by the model chosen now and thinking as hard as
     * was chosen now. One chosen since it was opened takes it over between turns, by going on with it — the mind is
     * not told, for which model answers was never its business.
     */
    async function current(id: string): Promise<Open> {
        const one = found(id)
        if (one.turning || (one.driver === opts.driver() && one.effort === opts.host.effort())) return one
        await one.conversation.close()
        const next = await begin(one.asked, one.transcript, one.heard, null)
        open.set(id, next)
        return next
    }

    /** Another conversation, begun from just before a message of this one. */
    async function branched(asked: Asked, resume: string, before: string): Promise<{ id: string; resumed: boolean }> {
        const from = open.get(resume)?.transcript ?? await Transcript({ folder: opts.folder, id: resume, failed: opts.failed })
        const at = Number(before)
        if (!Number.isInteger(at) || at < 0 || at > from.length) throw err("SERVICE_INVALID", { detail: `"${before}" marks no message of conversation ${resume}`, context: { id: resume } })
        const transcript = await Transcript({ folder: opts.folder, id: crypto.randomUUID(), failed: opts.failed })
        for (const entry of from.before(at)) transcript.add(entry)
        const { keeps } = opts.driver()
        const seat = keeps === null ? null : from.seat(keeps)
        const mark = keeps === null ? null : from.marked(at, keeps)
        const one = await begin(asked, transcript, Heard(), seat && mark !== null && at > 0 ? { resume: seat.id, before: mark } : null)
        open.set(transcript.id, one)
        return { id: transcript.id, resumed: from.existed || from.length > 0 }
    }

    /** Go on with the conversation of this id — or null when nobody has it. */
    async function resumed(asked: Asked, id: string): Promise<Open | null> {
        const transcript = await Transcript({ folder: opts.folder, id: id, failed: opts.failed })
        if (transcript.existed) return await begin(asked, transcript, Heard(), null)
        // From before transcripts were kept, an id was the name the model's own store has it by.
        if (opts.driver().keeps === null) return null
        const one = await begin(asked, transcript, Heard(), { resume: id })
        if (one.conversation.resumed) return one
        await one.conversation.close()
        return null
    }

    const methods: Record<string, (args: Readonly<Record<string, unknown>>, signal?: AbortSignal) => Promise<unknown>> = {
        async open(args) {
            const asked = args.brief as Asked
            if (typeof asked?.instructions !== "string") throw err("SERVICE_INVALID", { detail: "open takes { instructions, resume?, before?, runs? }" })
            const { resume, before } = asked
            if (resume !== undefined && before !== undefined) return await branched(asked, resume, before)
            // Opened again by a mind that has started over: the one it has is the one it means.
            if (resume !== undefined && open.has(resume)) return { id: resume, resumed: true }

            const earlier = resume !== undefined ? await resumed(asked, resume) : null
            if (resume !== undefined && !earlier) opts.lost(resume)
            const one = earlier ?? await begin(asked, await Transcript({ folder: opts.folder, id: crypto.randomUUID(), failed: opts.failed }), Heard(), null)
            open.set(one.transcript.id, one)
            return { id: one.transcript.id, resumed: earlier !== null }
        },

        async say(args) {
            const said = args.said as ConverseSaid
            const pictures = said?.pictures ?? []
            if (typeof said?.text !== "string" || (said.text === "" && pictures.length === 0)) throw err("SERVICE_INVALID", { detail: "say takes { text, pictures? }, with something to say" })
            const one = await current(args.id as string)
            // Refused whole: answering the words alone would read as having seen.
            if (pictures.length > 0 && !one.driver.sees) throw err("MODEL_SEES_NOTHING", { context: { id: args.id } })
            one.turning = true
            one.saying = said
            await one.conversation.say(said)
        },

        async next(args, signal) {
            return found(args.id as string).heard.next(args.heard as number, signal)
        },

        async answer(args) {
            const one = found(args.id as string)
            const answer = args.answer as ConverseAnswer
            // Before the model has it, which may read it from there.
            one.transcript.add({ kind: "answer", step: answer.step, ok: answer.ok, text: answer.text })
            await one.conversation.answer(answer)
        },

        async interrupt(args) {
            await found(args.id as string).conversation.interrupt()
        },
    }

    return {
        async call(method, args, signal) {
            const served = methods[method]
            if (!served) throw err("SERVICE_INVALID", { detail: `converse@1 has no ${method}`, context: { method: method } })
            return served(args, signal)
        },

        async interrupt() {
            await Promise.all([...open.values()].filter(one => one.turning).map(one => one.conversation.interrupt()))
        },

        async background() {
            const released = await Promise.all([...open.values()].filter(one => one.turning).map(one => one.conversation.background()))
            return released.includes(true)
        },

        async close() {
            const all = [...open.values()]
            open.clear()
            await Promise.all(all.map(async one => {
                await one.conversation.close()
                await one.transcript.settled()
            }))
        },
    }
}

export type ConversationsT = ReturnType<typeof Conversations>

/** What a model's own store has of it: where to go on from, and what to be told first. */
function resuming(transcript: TranscriptT, keeps: string): { resume: string; missed: readonly ConverseEntry[] } | null {
    const seat = transcript.seat(keeps)
    return seat && { resume: seat.id, missed: seat.missed }
}
