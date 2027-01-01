import { describe, expect, test } from "bun:test"
import { Talk } from "../../src/conversations/index"

/** An agent whose turns end when the test says so. */
function setup(continuous = false) {
    const heard: string[] = []
    let turn: ReturnType<typeof Promise.withResolvers<{ interrupted?: boolean }>> | null = null
    let script: ReturnType<typeof Promise.withResolvers<void>> | null = null
    let refusing = false
    let seq = 0
    const talk = Talk({
        continuous: continuous,
        request(message) {
            heard.push(`turn: ${message.content.join(" / ")}${message.stimuli.length ? ` +${message.stimuli.length}` : ""}`)
            seq++
            turn = Promise.withResolvers()
            queueMicrotask(() => talk.heard("cognet:stimulus:text", {}))
            return turn.promise
        },
        async ingest(message) {
            if (refusing) throw new Error("the turn has ended")
            heard.push(`joined: ${message.content.join(" / ")}${message.stimuli.length ? ` +${message.stimuli.length}` : ""}`)
        },
        script(name) { heard.push(`script: ${name}`); script = Promise.withResolvers(); return script.promise },
        interrupt() { heard.push("interrupt"); turn?.resolve({ interrupted: true }) },
        background: async () => { heard.push("background"); return true },
        newest: () => seq,
        changed: () => {},
    })
    const settle = () => Bun.sleep(1)
    return {
        talk, heard, settle,
        say: (text: string, pictures = 0) => talk.say({ content: [text], stimuli: Array.from({ length: pictures }, () => ({ type: "cognet:stimulus:visual", data: {} }) as never) }),
        step: async () => { talk.heard("cognet:tick:complete", {}); await settle() },
        finish: async () => { turn!.resolve({}); await settle() },
        fail: async () => { turn!.reject(new Error("no model")); await settle() },
        finishScript: async () => { script!.resolve(); await settle() },
        refuse: (now: boolean) => { refusing = now },
    }
}

describe("talking to one agent", () => {
    test("what is said during a turn joins it at its next step, in order", async () => {
        const { talk, heard, say, step } = setup()
        await say("go")
        await say("one")
        await say("two")
        expect(talk.state()).toMatchObject({ busy: true, queued: ["one", "two"] })
        await step()
        expect(heard).toEqual(["turn: go", "joined: one / two"])
        expect(talk.state().queued).toEqual([])
    })

    test("what still waits when a turn ends starts the next, even after a failure", async () => {
        const { talk, heard, say, finish, fail } = setup()
        await say("go")
        await say("then this")
        await fail()
        expect(heard).toEqual(["turn: go", "turn: then this"])
        await finish()
        expect(talk.state()).toMatchObject({ busy: false, queued: [] })
    })

    test("stopping a turn sends what waits now", async () => {
        const { talk, heard, say, settle, finish } = setup()
        await say("go")
        await say("stop that, do this")
        expect(talk.interrupt()).toBe(true)
        await settle()
        expect(heard).toEqual(["turn: go", "interrupt", "turn: stop that, do this"])
        await finish()
        expect(talk.interrupt()).toBe(false)
        expect(talk.state().interrupted).toBe(false)
        // The chain ended by itself, so how long it took is kept.
        expect(talk.state().turns).toHaveLength(1)
    })

    test("stopped with nothing waiting, it says it was stopped, and has no time to show", async () => {
        const { talk, say, settle } = setup()
        await say("go")
        talk.interrupt()
        await settle()
        expect(talk.state()).toMatchObject({ busy: false, interrupted: true, turns: [] })
    })

    test("nothing said after a script overtakes it", async () => {
        const { talk, heard, say, step, finish, finishScript } = setup()
        await say("go")
        await say("before")
        const ran = talk.script("tidy", {})
        await say("after")
        expect(talk.state().queued).toEqual(["before", 'Script("tidy")', "after"])
        await step()
        expect(heard).toEqual(["turn: go", "joined: before"])
        await finish()
        await step()
        expect(heard).toEqual(["turn: go", "joined: before", "script: tidy"])
        await finishScript()
        await ran
        expect(heard.at(-1)).toBe("turn: after")
    })

    test("pictures go with the words they were sent with", async () => {
        const { heard, say, step } = setup()
        await say("go")
        await say("look", 1)
        await say("and this")
        await step()
        expect(heard).toEqual(["turn: go", "joined: look +1", "joined: and this"])
    })

    test("a turn that could not take what waited leaves it for the next", async () => {
        const { heard, say, step, finish, refuse } = setup()
        await say("go")
        await say("late")
        refuse(true)
        await step()
        await finish()
        expect(heard).toEqual(["turn: go", "turn: late"])
    })

    test("a turn the agent began itself is waited out", async () => {
        const { talk, heard, say, settle } = setup()
        talk.heard("kernel:run:start", { context: { runId: "a" } })
        await say("hello")
        expect(talk.state()).toMatchObject({ busy: true, queued: ["hello"] })
        talk.heard("kernel:run:complete", { context: { runId: "a" } })
        await settle()
        expect(heard).toEqual(["turn: hello"])
    })

    test("a mind on its own clock is told at once, and is busy while it waits on something", async () => {
        const { talk, heard, say } = setup(true)
        talk.heard("cognet:activity", { data: { working: ["think"] } })
        await say("hey")
        expect(heard).toEqual(["joined: hey"])
        expect(talk.state()).toMatchObject({ busy: true, queued: [] })
    })

    test("what it waits on goes on in the background, only when it is waiting", async () => {
        const { talk, heard, say } = setup()
        expect(await talk.background()).toBe(false)
        await say("go")
        expect(await talk.background()).toBe(true)
        expect(heard).toEqual(["turn: go", "background"])
        talk.heard("axon:background", { data: { running: 2 } })
        expect(talk.state().background).toBe(2)
    })

    test("a script waiting when the agent goes is told so", async () => {
        const { talk, say } = setup()
        await say("go")
        const ran = talk.script("tidy", {})
        talk.dispose()
        await expect(ran).rejects.toThrow("stopped before this script ran")
    })
})
