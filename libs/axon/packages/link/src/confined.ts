import { mkdirSync, writeFileSync } from "node:fs"
import { err } from "@arcforge/err"
import { dirname, join } from "node:path"
import { profiling, type AxonBlueprint, type CapsulePolicy } from "@arcforge/types"
import { Confinement, entrypoint as resolveEntrypoint, probe, tierReady, type ProbeStatus } from "./confine"
import { resolveEnv } from "./confine/env"
import { boxedPid } from "./confine/netns"
import type { NetworkSpec } from "./confine/spec"
import { prepare, type SpawnedAgent } from "./spawn"
import type { SupervisorServices } from "./supervisor"
import { AGENT_BLUEPRINT_ENV } from "./entry"

/**
 * Spawning one agent INSIDE its box.
 *
 * Composes the two halves that were built separately: `prepare()` (sockets and
 * the link) and `Confinement()` (the OS wall). What this file owns is the
 * ordering and the mounts — everything a confined agent needs to exist that
 * neither half knows about on its own.
 */

type ConfinedOpts = {
    sessionId: string
    blueprint: AxonBlueprint
    /** The resolved policy — the same one the mediator enforces inside. */
    policy: CapsulePolicy
    services: SupervisorServices
    /** Absolute path to the agent entrypoint (`agent-main.ts` or its bundled form). */
    entrypoint: string
    /**
     * A directory to write the agent's CPU profile into when it exits — set
     * when the supervisor runs with AXON_PROFILE. Passed to the agent's Bun as
     * BUN_OPTIONS and made writable inside the box; absent, nothing profiles.
     */
    profile?: string
    /**
     * The environment of whoever asked for this agent, which its policy may grant from. This
     * process's own when not said: a daemon is started by a login or by nothing at all, and what
     * a person exported in their terminal is only in that terminal.
     */
    host?: Readonly<Record<string, string | undefined>>
    /** What the agent's code prints, as it does. */
    onPrinted?(text: string): void
    onError(error: Error): void
}

/**
 * Refuse a policy whose egress promise this runtime cannot keep.
 *
 * This belongs before `prepare()`: failing after sockets and a blueprint file
 * exist leaves a failed boot with resources it can never return to a caller.
 * `container` is intentionally exempt. Its contract is that an enclosing,
 * declared runtime owns OS isolation; Link cannot probe or configure that
 * runtime from inside it.
 */
export function assertNetworkConfinement(
    policy: CapsulePolicy,
    tier: "none" | "auto" | "container" | "hardened",
    status: ProbeStatus = probe(),
): void {
    if (!policy.net || tier === "container") return

    const missing: string[] = []
    if (!status.isLinux) missing.push("Linux")
    if (!status.bwrap) missing.push("bubblewrap (bwrap)")
    if (!status.systemd) missing.push("systemd-run")
    if (!status.nft) missing.push("nftables (nft)")
    if (!status.slirp) missing.push("slirp4netns")
    if (!status.capsh) missing.push("libcap (capsh)")
    if (tier === "hardened" && !status.userExists) missing.push("the axon-agent user")

    if (tier === "none") {
        throw err("CAPSULE_NET_UNAVAILABLE", {
            detail: 'a `net` policy cannot be enforced with isolation: "none"; use isolation: "auto" or "hardened"',
            context: { tier, missing },
        })
    }

    if (missing.length > 0) {
        throw err("CAPSULE_NET_UNAVAILABLE", {
            detail: `a \`net\` policy cannot be enforced because this host is missing: ${missing.join(", ")}`,
            context: { tier, missing },
        })
    }
}

export type ConfinedAgent = SpawnedAgent & {
    /** The child process. Killed by dispose(). */
    process: ReturnType<typeof Bun.spawn>
    /** Which tier actually built the box — reported, never assumed. */
    tier: "none" | "auto" | "container" | "hardened"
}

/**
 * Boot a confined agent and wait for it to connect.
 *
 * FAILS LOUD on a tier it cannot build. A runtime that quietly fell back to a
 * weaker tier when namespaces were unavailable would turn a misconfigured host
 * into a silent downgrade — which is the whole reason `container` is declared
 * rather than inferred.
 */
export async function spawnConfined(opts: ConfinedOpts): Promise<ConfinedAgent> {
    const tier = opts.policy.isolation ?? "none"

    // Validate the user-visible security contract before creating any boot
    // resources. There is no safe fallback from an allowlist to host egress.
    assertNetworkConfinement(opts.policy, tier)

    // Arm the listeners BEFORE the child exists: a child that dials before
    // anyone is listening gets ECONNREFUSED and dies at startup.
    let markBooted!: () => void
    const booted = new Promise<void>(resolve => { markBooted = resolve })

    const link = prepare({
        sessionId: opts.sessionId,
        services: {
            ...opts.services,
            commit(type, data, ctx) {
                // The agent's own boot diagnosis, on its way to the log. Also
                // fails the spawn — a caller awaiting a runtime that will
                // never exist should get the reason, not a timeout.
                if (type === "axon:boot:failed") {
                    const reported = (data as { error?: { message?: string } })?.error
                    bootFailure.reject(err("AGENT_BOOT_FAILED", {
                        detail: reported?.message ?? "the agent failed to boot",
                        context: { sessionId: opts.sessionId },
                    }))
                }
                if (type === "axon:boot:complete") markBooted()
                opts.services.commit(type, data, ctx)
            },
        },
        onError: opts.onError,
    })

    /**
     * The blueprint travels as a FILE, not an env var.
     *
     * It carries every tool's bundled source, so a real one runs to hundreds
     * of kilobytes — and `systemd-run` inlines the environment into its own
     * argv, so passing it inline blew past MAX_ARG_STRLEN (128KB on Linux,
     * regardless of the much larger ARG_MAX) and every spawn died with E2BIG.
     *
     * Written into the socket directory because that is already bind-mounted
     * into the box for the link: no second mount, no new hole, and it is
     * removed with the sockets on dispose.
     */
    const blueprintPath = join(link.root, "blueprint.json")
    writeFileSync(blueprintPath, JSON.stringify(opts.blueprint), { mode: 0o600 })

    /**
     * What the agent receives — built from nothing, never inherited.
     *
     * `resolveEnv` composes the agent's own `.env` with whatever
     * `policy.env.allow` grants from the host; the link's plumbing and the
     * blueprint path are the runtime floor and are added on top. Nothing else
     * crosses. See confine/env.ts for why the previous `{ ...process.env }`
     * was the single widest hole in the policy layer.
     */
    const host = opts.host ?? process.env
    const resolved = resolveEnv({
        agentEnv: opts.blueprint.env ?? {},
        policy: opts.policy.env,
        host: host as NodeJS.ProcessEnv,
    })

    if (opts.profile) mkdirSync(opts.profile, { recursive: true })
    const env: Record<string, string> = {
        ...resolved.env,
        ...link.env,
        ...(opts.profile ? { BUN_OPTIONS: profiling(opts.profile) } : {}),
        [AGENT_BLUEPRINT_ENV]: blueprintPath,
        /**
         * WHO THIS AGENT IS, as the platform knows it.
         *
         * A running agent could not name its own session: the id existed on
         * every record, every event and every socket path, and the one process
         * it identified had no way to read it. That is fine while nothing
         * inside needs to say "me" — and stops being fine the moment agent
         * code shells out to `axon`, because a subagent spawned that way has
         * no parent to nest under and becomes a root that outlives its
         * spawner.
         *
         * Set here rather than passed through the blueprint: it is a fact
         * about this INCARNATION, not about the agent's configuration, and a
         * reload must not carry a stale one.
         */
        AXON_SESSION_ID: opts.sessionId,
        /**
         * The exact CLI wrapper that launched this runtime.
         *
         * Subagents shell back through the CLI. Carrying the launcher keeps a
         * source `axonl` parent on the source build instead of resolving the
         * globally installed `axon`, which may be a different framework ABI.
         */
        // A programmatic Platform consumer may have no CLI at all. In that
        // case this key stays absent and @axon/subagent fails explicitly when
        // invoked; guessing an executable here would silently cross runtimes.
        ...(host.AXON_CLI ?? process.env.AXON_CLI ? { AXON_CLI: (host.AXON_CLI ?? process.env.AXON_CLI)! } : {}),
    }

    // Only "auto" and "hardened" build a box. "none" is the explicit opt-out;
    // "container" means a wall exists but somebody else owns it (see
    // CapsulePolicy.isolation); non-Linux has no primitives. All three run the
    // agent as an ordinary child with mediator-only enforcement.
    const buildsBox = (tier === "auto" || tier === "hardened") && process.platform === "linux"

    let command = [process.execPath, "run", opts.entrypoint]
    let cleanup: (() => Promise<void>) | null = null
    let network: NetworkSpec | null = null
    let stack: ReturnType<typeof Bun.spawn> | null = null

    if (buildsBox) {
        const status = probe()

        if (!tierReady(tier, status)) {
            link.connected.catch(() => {})
            throw new Error(`CAPSULE_CONFINE_UNAVAILABLE: tier "${tier}" needs primitives this host lacks (${JSON.stringify(status)})`)
        }

        const confinement = await Confinement({
            tier,
            cwd: opts.blueprint.paths.root,
            policy: opts.policy,
            entrypoint: opts.entrypoint,
            // Everything the box may see. `--clearenv` means this is the whole
            // of it: omit a name here and it does not exist inside.
            env,
            // The socket directory, so the agent can dial its supervisor.
            control: [link.root, ...(opts.profile ? [opts.profile] : [])],
            // The agent's own code: the project root holds the cognet bundle
            // under .agent/, the tool sources, and the node_modules the bundle
            // resolves against.
            project: [opts.blueprint.paths.root, dirname(opts.entrypoint)],
        }).build()

        command = [confinement.spawnCommand.command, ...confinement.spawnCommand.args]
        cleanup = confinement.cleanup
        network = confinement.network
    }

    const child = Bun.spawn(command, { windowsHide: true,
        /**
         * TWO ENVIRONMENTS, and conflating them breaks one or the other.
         *
         * What the AGENT receives is `env` — the agent's own `.env` plus what
         * `policy.env.allow` granted, and nothing else. Under confinement bwrap
         * enforces that with `--clearenv` and re-adds exactly that set, so what
         * is passed here never reaches the agent.
         *
         * But the command being spawned is not the agent: it is
         * `systemd-run → bwrap → …`, and those run on the HOST. `systemd-run
         * --user` talks to the user's session bus, so stripping the host
         * environment killed it with "Failed to connect to bus: No medium
         * found" — every confined agent with limits failed to boot, and the
         * error named dbus rather than anything a reader would connect to
         * policy.
         *
         * So the wrapper chain gets the host environment it needs, and the
         * BOX's environment is set by bwrap. When no box is built the resolved
         * env is all the agent gets, which is what keeps the unconfined path
         * honest — an `isolation: "none"` agent must not inherit the shell
         * either.
         */
        env: buildsBox ? { ...process.env, ...wrapperEnv(), ...env } : { ...floorEnv(host), ...env },
        /**
         * The agent runs in ITS OWN root, never the caller's directory.
         *
         * Its code should behave the same wherever it was invoked from, and
         * identically to how it runs deployed — where there is no invocation
         * directory at all. Inheriting the CLI's cwd made a script's
         * `fs.read("axon.config.ts")` depend on where the user happened to be
         * standing: it worked from inside the agent and failed one directory
         * up, which is the same script giving two answers.
         *
         * Set HERE rather than only on the confinement above: that path
         * configures the bwrap box, which an `isolation: "none"` agent never
         * builds — so an unboxed agent silently inherited the caller's cwd
         * while a boxed one did not.
         *
         * The invocation directory is not lost: it reaches the agent through
         * the blueprint as the platform's own `cwd`, for the things that
         * genuinely mean "where the user is".
         */
        cwd: opts.blueprint.paths.root,
        stdout: "pipe",
        stderr: "pipe",
    })

    /**
     * The box's network stack, attached once the child exists.
     *
     * `slirp4netns` needs a PID to join, so this cannot happen inside
     * `Confinement.build()` — the process does not exist until the spawn above.
     * It furnishes the box's namespace with a tap device and a route; the
     * launcher inside the box waits for that device before installing the nft
     * ruleset and exec'ing the agent.
     *
     * Runs as an ordinary child of the supervisor with no privilege. It dies
     * with the agent (nothing else holds the namespace open) and is killed
     * explicitly on dispose so a crashed agent cannot leave one behind.
     */
    if (network) {
        /**
         * The pid slirp joins is the one INSIDE the box, not the one we
         * spawned. See boxedPid() — every wrapper in the
         * `systemd-run → bwrap → launcher` chain stays in the host's
         * namespaces, and handing slirp the outer pid fails as
         * "setns(CLONE_NEWNET): Operation not permitted".
         */
        const inner = await boxedPid(child.pid)
        if (inner === null) {
            child.kill()
            link.connected.catch(() => {})
            throw err("CAPSULE_NET_UNAVAILABLE", {
                detail: "the box's network namespace never appeared, so egress filtering could not be attached",
                context: { pid: child.pid },
            })
        }

        stack = Bun.spawn([
            "slirp4netns",
            "--configure",
            "--mtu=65520",
            // The box must not be able to reach services on the HOST's loopback
            // — a filter on external egress that left localhost open would be
            // trivially bypassed by anything the user happens to be running.
            "--disable-host-loopback",
            String(inner),
            "tap0",
        ], { windowsHide: true, stdout: "ignore", stderr: "pipe" })
    }

    /**
     * The agent must never outlive its supervisor.
     *
     * Without this, closing the TUI left the agent running: `Bun.spawn` does
     * not kill children on exit, so every session leaked a process that was
     * then reparented to init and kept its cognet, its capsule and its
     * sockets alive forever. Six were found running after a few minutes of
     * ordinary use.
     *
     * A synchronous `exit` handler is the only reliable cross-platform hook —
     * the same guarantee the capsule's own Spawn() has always had. It covers
     * a clean exit and an unhandled throw; it cannot cover SIGKILL, which is
     * what `--die-with-parent` in the bwrap box handles for the confined tier
     * and what the agent's own link-close watch handles for the unconfined
     * one (see agent-main).
     */
    const killOnExit = () => {
        try { child.kill() } catch { /* already gone is the outcome we wanted */ }
    }
    process.on("exit", killOnExit)

    /**
     * The agent's last words, captured while it boots.
     *
     * Nothing else reads this stream, and a boot failure is exactly when it
     * matters: the agent throws a fully-formed error, dies, and the supervisor
     * sees only a closed socket. Reported as LINK_PEER_CLOSED, that told a user
     * their agent disconnected while the actual cause — a missing cognet, a
     * tool that would not compile — was sitting unread in a pipe.
     */
    /**
     * A boot failure the agent reported through the link, as a promise the
     * spawn race can lose to. Never resolves in the normal case.
     */
    const bootFailure = (() => {
        let reject!: (error: Error) => void
        const promise = new Promise<never>((_r, rj) => { reject = rj })
        // Nothing awaits this until the race below, and an unobserved
        // rejection would be fatal in the meantime.
        promise.catch(() => {})
        return { promise, reject }
    })()

    const stderr: string[] = []
    // Held, not fired-and-forgotten: the exit arm below must read the agent's
    // last words AFTER the pipe has drained. `exited` can resolve before the
    // final chunk is read, and the diagnosis came back empty.
    const stderrDrained = (async () => {
        for await (const chunk of child.stderr as ReadableStream<Uint8Array>) {
            stderr.push(new TextDecoder().decode(chunk))
        }
    })().catch(() => { /* the pipe closing with the process is not itself a fault */ })

    /**
     * The agent's stdout, forwarded to ours.
     *
     * Piped rather than inherited so the supervisor decides where it goes,
     * but it MUST be drained: an unread pipe is discarded output today and a
     * blocked agent once the buffer fills. It was unread — a script's
     * `console.log` reached the agent's real console (its ALS capture does
     * not survive the dynamic import that runs a script), went into this
     * pipe, and vanished.
     *
     * Forwarded live rather than accumulated like stderr above: stderr is
     * held to diagnose a boot that never connects, while stdout is the
     * agent's own output to a person watching — buffering it until exit
     * would make a long-running script look silent.
     */
    // The tail is kept as well, because a TUI owns this process's stdout and
    // whatever an agent printed before dying is otherwise gone with the frame.
    const stdoutTail = Tail(4_000)
    const printed = new TextDecoder()
    const stdoutDrained = (async () => {
        for await (const chunk of child.stdout as ReadableStream<Uint8Array>) {
            process.stdout.write(chunk)
            const text = printed.decode(chunk, { stream: true })
            stdoutTail.push(text)
            opts.onPrinted?.(text)
        }
    })().catch(() => { /* the pipe closing with the process is not itself a fault */ })

    /**
     * Whichever happens first: the agent is up, or it is dead.
     *
     * Three outcomes, and each needed its own arm because each presented as a
     * hang or a lie before:
     *
     *   connected  — the socket came up. NOT the same as booted: the agent
     *                connects before it constructs its runtime, precisely so a
     *                boot failure is reportable.
     *   exited     — the process died. Without this arm `connected` stayed
     *                pending forever and a broken agent looked like a hang.
     *   bootFailed — the agent reported a boot failure through the link and
     *                then died. Its own diagnosis, which is far better than
     *                the closed socket the supervisor would otherwise see.
     *
     * `bootFailed` wins over `exited` when both fire, because the agent's own
     * error names the cause and the exit code only names the symptom.
     */
    /**
     * A boot that FAILS must clean up after itself.
     *
     * `cleanup` used to run only from `dispose()`, which a failed boot never
     * reaches — so every unsuccessful spawn permanently leaked its netup
     * directory (the launcher, the ruleset, the hosts file). Measured: ~100
     * stale `/tmp/axon-net-*` directories after a few test runs. On a machine
     * booting agents all day that is unbounded growth in /tmp, and the files
     * left behind describe the agent's network policy.
     *
     * The stack is torn down too: slirp holds the box's namespace open, and an
     * agent that died at boot must not leave one running.
     */
    let linked = false
    const abandon = async () => {
        process.removeListener("exit", killOnExit)
        stack?.kill()
        child.kill()
        await cleanup?.()
    }
    const outcome = await Promise.race([
        // Connected is NOT booted: the agent dials before it constructs its
        // runtime so it can report a boot failure. Axon's existing completion
        // event is the exact readiness fact; the former 250ms grace was both
        // a fixed startup cost and still only a guess.
        link.connected.then(async agent => {
            linked = true
            await Promise.race([booted, bootFailure.promise])
            return { booted: agent }
        }),
        bootFailure.promise,
        /*
         * An OUTCOME, not an error. This arm also runs for an agent that
         * booted and was later stopped on purpose — every agent exits
         * eventually — and `err()` files a report as it is built. Thrown from
         * here, every ordinary `axon <agent> -p` reported a fatal
         * AX-AGENT-006 "exited after connecting, before it finished booting"
         * as it stopped the agent it had just run. The error is built below,
         * only when this arm is what decided the race.
         */
        child.exited.then(async code => {
            // The agent may have reported a reason a moment before dying.
            // Give that commit a turn to land rather than racing past it.
            await Promise.race([bootFailure.promise, new Promise(r => setTimeout(r, 150))])
            // The pipes close with the process; bounded so a grandchild holding
            // one open cannot turn a diagnosis into a hang.
            await Promise.race([Promise.all([stderrDrained, stdoutDrained]), new Promise(r => setTimeout(r, 500))])
            return { exited: code, said: stderr.join("").trim() || stdoutTail.text().trim() }
        }),
    ]).catch(async error => {
        await abandon()
        throw error
    })

    if ("exited" in outcome) {
        await abandon()
        const when = linked ? "after connecting, before it finished booting" : "before connecting"
        throw err("AGENT_BOOT_FAILED", {
            detail: outcome.said
                ? `the agent process exited with code ${outcome.exited} ${when}:\n${outcome.said}`
                : `the agent process exited with code ${outcome.exited} ${when}, and printed nothing`,
            context: { code: outcome.exited, tier, stage: linked ? "connected" : "spawned" },
        })
    }
    const spawned = outcome.booted

    return {
        ...spawned,
        process: child,
        tier: buildsBox ? tier : (tier === "container" ? "container" : "none"),
        dispose() {
            process.removeListener("exit", killOnExit)
            stack?.kill()
            child.kill()
            spawned.dispose()
            void cleanup?.()
        },
    }
}

/**
 * The host variables the WRAPPER CHAIN needs — never the agent's.
 *
 * `systemd-run --user` creates a transient scope through the user's systemd
 * instance, which it reaches over the session bus. Without these it cannot find
 * the bus at all. They are named explicitly rather than inherited wholesale so
 * that what the wrappers need stays legible and does not quietly grow.
 *
 * None of this reaches the agent: bwrap sits inside the chain and clears the
 * environment before exec'ing it.
 */
/**
 * The runtime floor, for a process no bwrap will build one for.
 *
 * `policy.env` already documents this set — "the RUNTIME FLOOR — HOME, PATH,
 * TZ, LANG and Axon's own plumbing. Not a grant; the box cannot start without
 * it, and it never appears in `axon policy` as though the user had asked for
 * it" — and `isFloor()` names the same members. bwrap lays it with `--setenv`.
 * Nothing laid it on the path where no bwrap runs, so an agent at the DEFAULT
 * tier started with no PATH at all and every shell command fell back to
 * /bin/sh's compiled-in guess. `axon: not found` for a binary sitting on the
 * user's PATH; `git: not found` for the same reason.
 *
 * The HOST's values, deliberately. Under bwrap the filesystem has been rebuilt
 * and the host's PATH would name directories that do not exist inside, so
 * there it is the bound system dirs. Here nothing has been taken away — the
 * process can already reach every one of those binaries — and withholding the
 * map to them is not isolation, it is breakage. What restricts execution is
 * `shell.allow`, which is a real gate and unaffected by any of this.
 *
 * NOT a grant, and never rendered as one: absent from `withheld` for the same
 * reason it is absent from `axon policy`.
 */
/**
 * The floor an UNCONFINED agent starts from.
 *
 * An allowlist, not a filter: the agent gets these host variables and nothing
 * else, so `isolation: "none"` does not quietly inherit the invoking shell.
 *
 * Notably ABSENT is `TMPDIR`, and that is deliberate rather than an oversight
 * now. Passing it would reconnect the agent to host state this boundary exists
 * to sever; anything inside the agent needing scratch space derives it from the
 * agent's own frame instead (see @arcforge/capsule/materialize). It is listed
 * here in prose because its absence once cost a release: tool loading called
 * `os.tmpdir()`, which reads TMPDIR, so host and agent resolved different
 * directories and every agent failed to boot on macOS while Linux — where
 * TMPDIR is usually unset on both sides — passed by coincidence.
 *
 * Exported for its test. Adding a name here widens what an agent can see, so
 * the list is asserted rather than assumed.
 */
export function floorEnv(host: Readonly<Record<string, string | undefined>> = process.env): Record<string, string> {
    const out: Record<string, string> = {}
    for (const key of ["PATH", "HOME", "PWD", "SHELL", "TERM", "USER", "LOGNAME", "LANG", "TZ"]) {
        const value = host[key]
        if (value !== undefined) out[key] = value
    }
    return out
}

function wrapperEnv(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const key of ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "PATH", "HOME", "USER"]) {
        const value = process.env[key]
        if (value !== undefined) out[key] = value
    }
    return out
}

/**
 * Where the agent entrypoint may live, relative to whoever OWNS it.
 *
 * The published CLI ships it bundled beside the app; in the workspace it is
 * the TypeScript source. Checked in that order for the same reason the
 * capsule's own resolution was: getting it wrong is total — the box execs a
 * path that does not exist and every boot fails with "Module not found".
 *
 * The DIRECTORY is a parameter rather than `import.meta.dir`, because the
 * entrypoint no longer lives beside this file. `agent-main.ts` runs inside the
 * box and reaches the cloud, the session log and the blueprint scanners — none
 * of which belong in a transport package — so it stayed with the platform when
 * the wire moved out. Resolving from here would name a path in this package
 * that nothing ever writes.
 */
export function agentEntrypoints(dir: string): string[] {
    return [
        join(dir, "agent-main.js"),
        join(dir, "agent-main.ts"),
        /*
         * The split-bundle layout: the caller resolved `dir` from its own
         * `import.meta.dir`, and under `splitting: true` that code lives in
         * `chunks/` while the entrypoint sits beside the app one level up.
         *
         * Listed as extra CANDIDATES rather than by rewriting the directory,
         * because both layouts are real — a single-file build still puts it
         * beside the caller — and this function's whole contract is "the paths
         * a build may have produced". Ordered after the direct hits so a local
         * entrypoint always wins over one found by walking up.
         */
        join(dir, "..", "agent-main.js"),
        join(dir, "..", "agent-main.ts"),
    ]
}

/** Resolve the agent entrypoint from the candidates a build may have produced. */
export function agentEntrypoint(candidates: string[]): string {
    return resolveEntrypoint(candidates)
}

/** The last `limit` characters of a stream, for a diagnosis that must stay bounded. */
function Tail(limit: number) {
    let text = ""
    return {
        push(chunk: string) {
            text = (text + chunk).slice(-limit)
        },
        text() {
            return text
        },
    }
}
