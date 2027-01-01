import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { err } from "@arcforge/err"
import type { AxonError, ConverseEntry, ConversePicture } from "@arcforge/types"

/** The conversation as one model's own store has it: its name there, and how many of our entries it has seen. */
type Seat = { id: string; seen: number }

/** An entry, and the mark a model's own store knows it by. */
type Kept = { entry: ConverseEntry; mark?: { keeps: string; mark: string } }

/** A line of the file: an entry, or a model taking the conversation over. A picture is a file of its own beside it. */
type Line =
    | { entry: Stored; mark?: Kept["mark"] }
    | { seat: { keeps: string; id: string } | null }

type Stored = Exclude<ConverseEntry, { kind: "said" }> | { kind: "said"; text: string; pictures?: Array<{ mime: string; file: string }> }

type TranscriptOpts = {
    /** Where conversations are kept. */
    folder: string
    id: string
    /** A write that could not be made. Nobody awaits one, so this is how it is raised. */
    failed(error: AxonError): void
}

/**
 * Transcript — one conversation as the machine keeps it, whichever models it
 * is had with.
 *
 * A model that holds its own conversation keeps a store nobody else can read,
 * and one that holds none keeps nothing. This is what they have in common: it
 * is what a model is given when it takes over from another, and all there is
 * of a conversation with a model that has no store.
 *
 * In memory it is always up to date; the file is written after, in order.
 */
export async function Transcript(opts: TranscriptOpts) {
    // The id comes from a mind, and names a folder.
    if (!/^[\w-]+$/.test(opts.id)) throw err("SERVICE_INVALID", { detail: `"${opts.id}" is not the id of a conversation`, context: { id: opts.id } })
    const folder = join(opts.folder, opts.id)
    const file = join(folder, "transcript.jsonl")
    const kept: Kept[] = []
    /** The conversation as it stands: from its newest summary on, with what that left as it was. */
    let standing: ConverseEntry[] = []
    const seats = new Map<string, Seat>()
    /** Whose store has the conversation now. Null: nobody's but ours. */
    let seated: string | null = null
    /** Words still being written: one entry, put in the file once it is whole. */
    let writing: { kind: "text"; text: string } | null = null
    let written: Promise<unknown> = Promise.resolve()

    const existed = await load()

    async function load(): Promise<boolean> {
        const text = await readFile(file, "utf8").catch(cause => {
            if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null
            throw cause
        })
        if (text === null) return false
        const lines = text.split("\n")
        for (const [at, line] of lines.entries()) {
            if (line === "") continue
            let read: Line
            try {
                read = JSON.parse(line) as Line
            } catch (cause) {
                // Cut off as the machine went down: there is nothing after it to lose.
                if (at === lines.length - 1) break
                throw cause
            }
            if ("seat" in read) sit(read.seat)
            else keep(await restored(read.entry), read.mark)
        }
        leave()
        return true
    }

    function keep(entry: ConverseEntry, mark?: Kept["mark"]): void {
        kept.push({ entry: entry, ...(mark ? { mark: mark } : {}) })
        if (entry.kind === "summary") standing = [entry, ...standing.slice(standing.length - entry.kept)]
        else standing.push(entry)
    }

    async function restored(entry: Stored): Promise<ConverseEntry> {
        if (entry.kind !== "said") return entry
        const { pictures, ...rest } = entry
        if (!pictures) return rest
        return { ...rest, pictures: await Promise.all(pictures.map(async one => ({ mime: one.mime, data: (await readFile(join(folder, one.file))).toString("base64") }))) }
    }

    /** One write, after the ones before it. Nobody awaits it: one that fails is raised. */
    function write(work: () => Promise<unknown>): void {
        written = written.then(work).catch(cause => opts.failed(err("SESSION_WRITE_FAILED", { cause: cause, context: { type: "conversation", id: opts.id } })))
    }

    function line(one: Line): void {
        write(async () => {
            await mkdir(folder, { recursive: true })
            await appendFile(file, `${JSON.stringify(one)}\n`)
        })
    }

    function flush(): void {
        if (writing) line({ entry: writing })
        writing = null
    }

    /** The store that has the conversation has seen all there is so far. */
    function leave(): void {
        const seat = seated !== null ? seats.get(seated) : undefined
        if (seat) seat.seen = kept.length
    }

    function sit(seat: { keeps: string; id: string } | null): void {
        leave()
        seated = seat?.keeps ?? null
        if (seat) seats.set(seat.keeps, { id: seat.id, seen: kept.length })
    }

    async function put(entry: ConverseEntry, mark: Kept["mark"]): Promise<void> {
        await mkdir(folder, { recursive: true })
        const stored: Stored = entry.kind !== "said" ? entry : {
            kind: "said",
            text: entry.text,
            ...(entry.pictures?.length ? { pictures: await Promise.all(entry.pictures.map(picture => shelved(picture))) } : {}),
        }
        await appendFile(file, `${JSON.stringify({ entry: stored, ...(mark ? { mark: mark } : {}) })}\n`)
    }

    /** A picture's own file, named by what is in it. */
    async function shelved({ mime, data }: ConversePicture): Promise<{ mime: string; file: string }> {
        const bytes = Buffer.from(data, "base64")
        const name = `${Bun.hash(bytes).toString(16)}.${mime.split("/").at(-1)!.replace(/\W.*$/, "")}`
        await writeFile(join(folder, name), bytes)
        return { mime: mime, file: name }
    }

    return {
        id: opts.id,
        /** Whether it was here before now. */
        existed: existed,
        get length() { return kept.length },

        add(entry: ConverseEntry, mark?: Kept["mark"]): void {
            if (entry.kind === "text") {
                if (writing) writing.text += entry.text
                else {
                    writing = { kind: "text", text: entry.text }
                    keep(writing)
                }
                return
            }
            flush()
            keep(entry, mark)
            write(() => put(entry, mark))
        },

        /** The conversation as it stands now, its older part as a summary once it has one. */
        get standing(): readonly ConverseEntry[] { return standing },

        /** What a store has of it: its id there, and what was said since it last had it. Null: it never had it. */
        seat(keeps: string): { id: string; missed: ConverseEntry[] } | null {
            const seat = seats.get(keeps)
            if (!seat) return null
            const missed = seated === keeps ? [] : kept.slice(seat.seen).map(one => one.entry).filter(entry => entry.kind !== "summary")
            return { id: seat.id, missed: missed }
        },

        /** A model has it now, in its own store or — null — in none. */
        takenBy(seat: { keeps: string; id: string } | null): void {
            const same = seat === null ? seated === null : seated === seat.keeps && seats.get(seat.keeps)?.id === seat.id
            if (same) return
            flush()
            sit(seat)
            line({ seat: seat })
        },

        /** The mark a store knows the message at `at` by. */
        marked(at: number, keeps: string): string | null {
            const mark = kept[at]?.mark
            return mark?.keeps === keeps ? mark.mark : null
        },

        /** Everything before the message at `at`, to begin another conversation from. */
        before: (at: number): ConverseEntry[] => kept.slice(0, at).map(one => one.entry),

        /** Once all of it is in the file. */
        async settled(): Promise<void> {
            flush()
            await written
        },
    }
}

export type TranscriptT = Awaited<ReturnType<typeof Transcript>>
