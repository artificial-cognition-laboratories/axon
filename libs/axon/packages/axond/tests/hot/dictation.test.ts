import { expect, test } from "bun:test"
import { appendFileSync, existsSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { EventEmitter } from "node:events"
import { Capture, Dictation } from "../../src/dictation/index"
import { Segments } from "../../src/dictation/segments"

/** A microphone that has already heard something, and a keyboard that may not be there. */
function setup(keyboard: boolean) {
    const typed: string[] = []
    let path: string | null = null
    const wav = join(mkdtempSync(join(tmpdir(), "axd-")), "one.wav")
    const dictation = Dictation({
        models: { state: () => ({ cached: [{ id: "whisper", in: ["audio"], out: ["text"] }] }), run: async () => ({ text: " and send it" }) } as never,
        preferences: { text: (_key, fallback) => fallback, set: ({ value }) => value },
        capture: {
            get recording() { return path !== null }, get since() { return 1 }, get path() { return path },
            start: () => { writeFileSync(wav, Buffer.alloc(64)); path = wav },
            stop: async () => { path = null; return { path: wav, durationMs: 900 } },
            cancel: () => { path = null }, levels: () => [],
        } as never,
        inject: { available: keyboard, type: async (text: string) => { typed.push(text) } } as never,
        keybind: { available: false } as never,
        segments: { next: () => null, hasSpeech: () => true, slice: (_from: string, _span: unknown, to: string) => writeFileSync(to, "") } as never,
    })
    return { dictation, typed }
}

test("spoken words are typed at the cursor, and only handed back to a caller that asked for that", async () => {
    const { dictation, typed } = setup(true)
    await dictation.start({ typed: false })
    expect((await dictation.stop()).text).toBe("and send it")
    expect(typed).toEqual([])
    // The next recording is the ordinary kind again.
    await dictation.start()
    await dictation.stop()
    expect(typed).toEqual(["and send it"])
})

test("handing words back needs no keyboard", async () => {
    const { dictation } = setup(false)
    await expect(dictation.start()).rejects.toThrow("wtype")
    await dictation.start({ typed: false })
    expect((await dictation.stop()).text).toBe("and send it")
})

test("loudness is every whole reading since the one asked from, and none twice", () => {
    let file = ""
    const capture = Capture({ root: mkdtempSync(join(tmpdir(), "axd-")), spawnProcess: ((_: string, args: string[]) => {
        file = args.find(arg => arg.endsWith(".wav"))!
        return new EventEmitter()
    }) as never })
    const sound = (level: number, windows: number): Buffer => {
        const samples = Buffer.alloc(windows * 640)
        for (let at = 0; at < samples.length; at += 2) samples.writeInt16LE(Math.round(level * 32767), at)
        return samples
    }
    expect(capture.loudness(0)).toEqual({ from: 0, levels: [] })
    capture.start()
    expect(capture.loudness(0)).toEqual({ from: 0, levels: [] })
    writeFileSync(file, Buffer.concat([Buffer.alloc(44), sound(0, 2), sound(0.5, 1), Buffer.alloc(100)]))
    const first = capture.loudness(0)
    expect(first.levels.map(level => Number(level.toFixed(2)))).toEqual([0, 0, 0.5])
    expect(capture.loudness(3)).toEqual({ from: 3, levels: [] })
    // The part of a reading that was there is not counted until the rest of it is.
    appendFileSync(file, Buffer.concat([Buffer.alloc(540), sound(1, 1)]))
    const next = capture.loudness(3)
    expect([next.from, next.levels.map(Math.round)]).toEqual([3, [0, 1]])
})

/** A recording whose phrases are closed one at a time, and a model answered by hand. */
function phrases(run: (input: string) => Promise<unknown>) {
    const wav = join(mkdtempSync(join(tmpdir(), "axd-")), "one.wav")
    let path: string | null = null
    const said = [{ from: 44, to: 100, durationMs: 1 }]
    const dictation = Dictation({
        models: { state: () => ({ cached: [{ id: "whisper", in: ["audio"], out: ["text"] }] }), run: async ({ input }: { input: string }) => run(input) } as never,
        preferences: { text: (_key, fallback) => fallback, set: ({ value }) => value },
        capture: {
            get recording() { return path !== null }, get since() { return 1 }, get path() { return path },
            start: () => { writeFileSync(wav, Buffer.alloc(200)); path = wav },
            stop: async () => { path = null; return { path: wav, durationMs: 900 } },
            cancel: () => { path = null }, levels: () => [],
        } as never,
        inject: { available: true, type: async () => {} } as never,
        keybind: { available: false } as never,
        segments: { next: (_path: string, from: number) => said.find(one => one.from >= from) ?? null, hasSpeech: () => false, slice: (_from: string, _span: unknown, to: string) => writeFileSync(to, "") } as never,
    })
    return { dictation, wav }
}

test("the phrase still with the model when the microphone closes is part of what was said", async () => {
    let answer = (_text: string): void => {}
    const { dictation } = phrases(() => new Promise(resolve => { answer = text => resolve({ text: text }) }))
    await dictation.start({ typed: false })
    await Bun.sleep(150)
    const stopping = dictation.stop()
    await Bun.sleep(20)
    answer("the last words")
    expect((await stopping).text).toBe("the last words")
})

test("a phrase that failed is tried again for a caller given the words at the end", async () => {
    let tries = 0
    const { dictation } = phrases(async () => { if (tries++ === 0) throw new Error("busy"); return { text: "heard at last" } })
    await dictation.start({ typed: false })
    await Bun.sleep(150)
    expect((await dictation.stop()).text).toBe("heard at last")
})

test("words that come after a recording was thrown away are not in the next one", async () => {
    const answers: ((text: string) => void)[] = []
    const { dictation } = phrases(() => new Promise(resolve => { answers.push(text => resolve({ text: text })) }))
    await dictation.start({ typed: false })
    await Bun.sleep(150)
    dictation.cancel()
    await dictation.start({ typed: false })
    answers[0]!("not this")
    await Bun.sleep(150)
    answers[1]!("but this")
    expect((await dictation.stop()).text).toBe("but this")
})

test("a recording is kept only when asked for, and then even when nothing could be made of it", async () => {
    const { dictation, wav } = phrases(async () => { throw new Error("no model") })
    await dictation.start({ typed: false, keep: true })
    await Bun.sleep(150)
    expect(await dictation.stop()).toMatchObject({ text: "", audio: wav, problem: "no model" })
    expect(existsSync(wav)).toBe(true)
    await dictation.start({ typed: false })
    await Bun.sleep(150)
    await expect(dictation.stop()).rejects.toThrow("no model")
    expect(existsSync(wav)).toBe(false)
})

/** A recording of a room, with someone speaking in it for the middle second when `voice` is above it. */
function room(noise: number, voice: number): string {
    const file = join(mkdtempSync(join(tmpdir(), "axd-")), "room.wav")
    const samples = Buffer.alloc(3 * 32000)
    for (let at = 0; at < samples.length / 2; at++) {
        const level = at >= 16000 && at < 32000 ? Math.max(noise, voice) : noise
        samples.writeInt16LE(Math.round(level * 32767 * (at % 2 ? 1 : -1)), at * 2)
    }
    writeFileSync(file, Buffer.concat([Buffer.alloc(44), samples]))
    return file
}

test("a quiet voice is heard over a quiet room when asked for, and a room alone never is", () => {
    const faint = Segments({ faint: true })
    expect(Segments().next(room(0.001, 0.01), 0)).toBeNull()
    expect(faint.next(room(0.001, 0.01), 0)?.from).toBe(44 + 32000)
    expect(faint.next(room(0.001, 0.2), 0)?.from).toBe(44 + 32000)
    for (const noise of [0, 0.001, 0.005, 0.015]) {
        expect(faint.next(room(noise, 0), 0)).toBeNull()
        expect(faint.hasSpeech(room(noise, 0), 0)).toBe(false)
    }
})
