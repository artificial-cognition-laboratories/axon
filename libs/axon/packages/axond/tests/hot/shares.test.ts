import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Capture, type CaptureOpts } from "../../src/shares/capture"
import { Jpegs, sizeOf } from "../../src/shares/jpegs"
import { Shares, type Sharing } from "../../src/shares/index"

/** A JPEG as far as its marks and its frame header go. `name` tells one from another. */
function jpeg(name: number, width = 2560, height = 1440): Buffer {
    const header = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0, 0, 0, 0, 0x01, 0x01, 0x11, 0x00])
    header.writeUInt16BE(height, 5)
    header.writeUInt16BE(width, 7)
    return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46]), header, Buffer.from([name, name]), Buffer.from([0xff, 0xd9])])
}
const nameOf = (data: string): number => Buffer.from(data, "base64").at(-3)!
async function until(done: () => boolean) {
    for (const by = Date.now() + 2_000; !done() && Date.now() < by;) await Bun.sleep(2)
}

describe("a stream of pictures", () => {
    test("comes apart into whole ones, however it was cut", () => {
        const stream = Buffer.concat([jpeg(1), jpeg(2), jpeg(3)])
        for (const cut of [1, 2, 7, stream.length]) {
            const got: number[] = []
            const jpegs = Jpegs(picture => got.push(picture.at(-3)!))
            for (let at = 0; at < stream.length; at += cut) jpegs.take(stream.subarray(at, at + cut))
            expect(got).toEqual([1, 2, 3])
        }
    })

    test("says how large each is", () => {
        expect(sizeOf(jpeg(1, 1920, 1080))).toEqual({ width: 1920, height: 1080 })
    })
})

describe("a recorder", () => {
    let dir = ""
    beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "shares-")) })
    afterEach(() => rmSync(dir, { recursive: true, force: true }))

    async function recorded(command: string): Promise<{ saw: number; why: string | null; cause: unknown }> {
        const result = { saw: 0, why: null as string | null, cause: undefined as unknown }
        Capture({ command: command, saw: () => { result.saw++ }, ended: (why, cause) => { result.why = why; result.cause = cause } })
        await until(() => result.why !== null)
        return result
    }

    test("whose picker was closed with nothing picked is no fault", async () => {
        expect(await recorded("echo 'gsr error: gsr_capture_portal_setup: desktop portal capture failed. It seems like desktop portal capture was canceled by the user.' >&2; exit 60")).toEqual({ saw: 0, why: "cancelled", cause: undefined })
    })

    test("that stops before a single picture says why", async () => {
        const { cause } = await recorded("echo 'gsr info: starting' >&2; echo 'gsr error: no such portal' >&2; exit 1")
        expect(String((cause as Error).message)).toContain("no such portal")
    })

    test("that stops after some is what was shared going away", async () => {
        writeFileSync(join(dir, "one"), jpeg(1))
        expect(await recorded(`cat ${join(dir, "one")}; exit 1`)).toEqual({ saw: 1, why: "closed", cause: undefined })
    })

    test("is stopped whole: none of its programs goes on", async () => {
        const mark = `61.${process.pid}`
        const capture = Capture({ command: `sleep ${mark} | sleep ${mark}`, saw: () => {}, ended: () => { throw new Error("said so, though it was asked for") } })
        const running = (): number => Bun.spawnSync(["pgrep", "-fx", `sleep ${mark}`]).stdout.toString().split("\n").filter(Boolean).length
        await until(() => running() === 2)
        expect(running()).toBe(2)
        capture.stop()
        await until(() => running() === 0)
        expect(running()).toBe(0)
    })
})

/** Shares over a stand-in recorder and agent. */
function setup() {
    const captures: Array<CaptureOpts & { stopped: boolean }> = []
    const seen: Array<{ channel: string; name: number }> = []
    const logged: unknown[] = []
    const agent = { there: true, slow: null as Promise<void> | null, opens: null as Error | null, looks: true }
    const shares = Shares({
        unwatchedMs: 40,
        capture: opts => {
            const one = { ...opts, stopped: false }
            captures.push(one)
            return { stop: () => { one.stopped = true } }
        },
        conversations: {
            open: async () => { if (agent.opens) throw agent.opens },
            sense: async ({ channel, data }) => {
                if (!agent.there) return false
                await agent.slow
                seen.push({ channel: channel, name: nameOf(data) })
                return true
            },
            takes: () => agent.looks,
            commit: async ({ type, data }) => { logged.push([type, data]) },
        },
    })
    const told: Sharing[] = []
    const leaving = new AbortController()
    const watch = (signal: AbortSignal): void => { void (async () => { for await (const now of shares.watch("s", signal)) told.push(now) })() }
    watch(leaving.signal)
    stops.push(() => { leaving.abort(); shares.dispose() })
    return { shares, captures, seen, logged, agent, told, watch, leave: () => leaving.abort(), start: () => shares.start({ agent: "/a", session: "s" }) }
}
const stops: (() => void)[] = []
afterEach(() => { for (const stop of stops.splice(0)) stop() })

describe("a screen lent to an agent", () => {
    test("is chosen, then seen, then taken back, and the agent's log says so", async () => {
        const { shares, captures, seen, logged, told, start } = setup()
        expect(await start()).toBe("/screen")
        await until(() => told.at(-1)?.shares.length === 1)
        expect(told.at(-1)).toEqual({ shares: [{ channel: "/screen", size: null, taken: true }], problem: null })
        captures[0]!.saw(jpeg(1))
        await until(() => told.at(-1)?.shares[0]?.size != null)
        expect(told.at(-1)).toEqual({ shares: [{ channel: "/screen", size: { width: 2560, height: 1440 }, taken: true }], problem: null })
        await shares.stop({ session: "s" })
        await until(() => told.at(-1)?.shares.length === 0)
        expect(captures[0]!.stopped).toBe(true)
        expect(seen).toEqual([{ channel: "/screen", name: 1 }])
        expect(logged).toEqual([
            ["axon:sense:lent", { channel: "/screen", kind: "screen", width: 2560, height: 1440 }],
            ["axon:sense:returned", { channel: "/screen", why: "it was taken back" }],
        ])
    })

    test("can be one of several, and stopping one leaves the other", async () => {
        const { shares, captures, seen, told, start } = setup()
        expect([await start(), await start()]).toEqual(["/screen", "/screen/2"])
        await shares.stop({ session: "s", channel: "/screen" })
        captures[0]!.saw(jpeg(1))
        captures[1]!.saw(jpeg(2))
        await until(() => seen.length > 0)
        await until(() => told.at(-1)?.shares[0]?.size != null)
        expect(seen).toEqual([{ channel: "/screen/2", name: 2 }])
        expect(told.at(-1)?.shares.map(share => share.channel)).toEqual(["/screen/2"])
        expect(await start()).toBe("/screen")
    })

    test("shows a slow agent the newest picture, not all it missed", async () => {
        const { captures, seen, agent, start } = setup()
        await start()
        const slow = Promise.withResolvers<void>()
        agent.slow = slow.promise
        for (const name of [1, 2, 3, 4]) captures[0]!.saw(jpeg(name))
        slow.resolve()
        await until(() => seen.length === 2)
        await Bun.sleep(20)
        expect(seen.map(one => one.name)).toEqual([1, 4])
    })

    test("goes on through a restart, and what the agent was not there for is shown when it is back", async () => {
        const { captures, seen, agent, start } = setup()
        await start()
        agent.there = false
        captures[0]!.saw(jpeg(1))
        await Bun.sleep(20)
        expect(seen).toEqual([])
        agent.there = true
        await until(() => seen.length > 0)
        expect(seen.map(one => one.name)).toEqual([1])
    })

    test("ends with its agent, and nothing goes on recording", async () => {
        const { shares, captures, logged, told, start } = setup()
        await start()
        captures[0]!.saw(jpeg(1))
        await until(() => logged.length === 1)
        shares.left("s")
        await until(() => told.at(-1)?.shares.length === 0)
        expect(captures[0]!.stopped).toBe(true)
        expect(logged.length).toBe(1)
        expect(told.at(-1)?.problem).toBeNull()
    })

    test("ends once nobody is watching it, but not while a window reloads", async () => {
        const { captures, told, watch, leave, start } = setup()
        await start()
        await until(() => told.length > 0)
        leave()
        await Bun.sleep(10)
        const back = new AbortController()
        watch(back.signal)
        await Bun.sleep(80)
        expect(captures[0]!.stopped).toBe(false)
        back.abort()
        await until(() => captures[0]!.stopped)
        expect(captures[0]!.stopped).toBe(true)
    })

    test("that nobody picked is over without a word; one that failed says why, until the next", async () => {
        const { captures, told, start } = setup()
        await start()
        captures[0]!.ended("cancelled")
        await until(() => told.at(-1)?.shares.length === 0)
        expect(told.at(-1)).toEqual({ shares: [], problem: null })
        await start()
        captures[1]!.ended("closed", new Error("no portal"))
        await until(() => told.at(-1)?.problem !== null)
        expect(told.at(-1)).toEqual({ shares: [], problem: "no portal" })
        await start()
        await until(() => told.at(-1)?.problem === null)
        expect(told.at(-1)?.problem).toBeNull()
    })

    test("is not recorded for an agent that would not start", async () => {
        const { captures, agent, start } = setup()
        agent.opens = new Error("it would not start")
        await expect(start()).rejects.toThrow("it would not start")
        expect(captures[0]!.stopped).toBe(true)
    })
})
