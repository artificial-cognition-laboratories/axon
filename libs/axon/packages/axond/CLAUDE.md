# @arcforge/axond

## What This Is

The Axon daemon — one process per user, per machine, owning everything no
single agent can own.

Not an inference server. Inference is its first tenant, not its purpose. The
job is *"I am the one process on this box that holds shared state"*, and five
things need that:

- **machine** — the GPU. Two agents deciding independently that 6GB is free is
  how both take it.
- **agents** — every agent running here. A registry a terminal cannot outlive.
- **models** — one resident copy of a weight, however many agents hold it.
- **dictation** — the microphone, and the words it becomes. The clearest case
  of all: a recording spans two keypresses that the compositor launches as two
  separate processes, so something resident has to hold the mic in between.
- **jobs** — work delegated to an agent, and the record of what happened. The
  layer ABOVE agents: an agent run is one attempt, a job is the thing you asked
  for, and the difference shows up on the second attempt. `AgentRecord.job`
  was already the correlation link; this is the other end of it.

**Dictation is the thesis, demonstrated.** Press a key, speak, and the words
are typed where the cursor already is — no window, no indicator, no chat box.
It needs the mic held across two processes, the speech model already resident
(a cold load costs the first word), and it must work with no terminal and no
editor open. Nothing but a daemon can do that, which is why it belongs in the
same product as a model manager: local models as an OS capability, not an app.

**Auto-use, never auto-install.** `Runtimes` reports which speech runtime this
machine can use and what faster one it is missing; nothing acquires anything on
its own. Installing goes through `omarchy-install-app`, which opens a visible
terminal and prompts for the password there — so this process never handles a
credential or invokes `sudo`, which is the line that keeps a desktop plugin
trustworthy on a store.

The bundled ONNX path stays the FLOOR: it needs no permissions and cannot be
missing, so dictation works out of the box and keeps working if a package is
absent or broken on someone's distro. Everything else is an accelerator.

**No GPU package is ever offered.** Arch's `whisper-cpp` is CPU-only — it
depends on `ggml`, whose own dependencies are `glibc libgcc libstdc++ libgomp`
and nothing else. The GPU builds live in the AUR at zero votes and zero
popularity and pull a full CUDA runtime; pointing a large userbase at an
unvetted one-person build is worse than publishing our own, because it vouches
for a stranger's binary. A GPU build is USED when already installed and never
suggested. The device is read from what the binary is LINKED against rather
than from its package name, because a build called `whisper-cpp` may be either.

**Anything the DESKTOP launches gets an environment your shell does not have,
and `desktopCommand()` is the one answer to it.** This trap has been hit four
separate ways: the boot unit's `ExecStart` naming a bare `axon` (systemd does
not search the user's PATH), the same unit with an absolute path failing on
`env: 'bun'` (the shebang's interpreter is not on a service's PATH either, 671
restarts), a dictation keybind naming a bare `axon` (a Hyprland exec has no
`~/.cache/.bun/bin`, and a keypress did exactly what a typo does), and that
keybind with an absolute path hitting the shebang again. Every check of these
passes, because every check runs in the shell that has the right PATH. One
function now builds the whole line — PATH exported, binary resolved, operands
appended — and it resolves `axonl` under a source build so the two stores
cannot silently reach each other.

The chord is registered LIVE via `hyprctl eval`, never by editing anyone's
config. A plugin that rewrites a hand-maintained `bindings.lua` owns a merge
problem forever and leaves a dead keybind behind at uninstall. The cost is that
a binding does not survive a compositor reload, which is why `serve()`
re-applies it at every start — and why `dictation.bound` records what was last
bound, so changing the chord clears the old one instead of leaking it.

**What an agent was in the middle of outlives the daemon** (`src/conversations/`).
`Work` keeps one small file per session under `<root>/unfinished` for as long as
its agent is at something: what was said and not read, and what waits in the
queue, which no log has. `Carrying` reads them: an agent cut off by the daemon
stopping goes on with the next one (within an hour), and one out of its plan
goes on when that resets (within a day). Each is off with a preference,
`carry.restart` and `carry.limit`. Cut off twice in a row, it waits for a
person: what it does may be what brings the daemon down. It is told on the
channel `CARRIED`, which a surface shows as something that happened and not as
the person's words. A mind that never finishes anything is not followed.

**shares** — screens and windows lent to an agent's session (`src/shares/`). The
recorder needs the desktop's picker and must outlive any one editor window, so it
is the daemon's. A share belongs to the session, not to the agent process: it goes
on through the agent's restarts (frames wait, newest only, until it is back) and
ends when the agent is let go, when it is taken back, or about five seconds after
nobody is watching it, so a closed chat or a crashed editor never leaves a screen
being recorded with nothing on show to say so. Frames go to the agent through the
link's `sense` verb and land in its session's media store; a mind that declares
`streams` without `/screen` is never woken by them.

`schedule` is the sixth domain and is deliberately unwired: boot-time agents and
cron-style wakeups are the reason this is a daemon rather than a library, and
naming the domain now is what stops it arriving as a concern bolted to the side.
It is also the closest thing to `jobs` — a schedule is a job with a trigger, and
whichever lands second should absorb the other rather than duplicate it.

## The Design

**Two roots, one shape.** `Axond()` is the server-side composition root;
`AxonDaemon()` is the client handle. They expose the SAME domains, which
is what lets the daemon be tested in-process without a socket — construct
`Axond()` and exercise it — while the transport is tested once, separately.

**No degraded mode.** The daemon is a dependency, not an optimisation. A
client's first request starts it (or replaces a stale one) through
`Connection`; if it still cannot be reached, the verb fails loudly with
DAEMON_NOT_RUNNING naming the fix. Nothing pretends to work without it.

**The client handle IS the SDK.** `daemon.agents.at(id)` returns an instance
handle you can talk to, not a record you look things up in. That distinction
is why a future SDK is this surface with documentation rather than a
translation layer over an RPC shape.

**A job's state is never stored, only folded.** `queued/running/blocked/...` is
a fold over an append-only event log, not a column. Locally that costs nothing —
there is one writer. It is a deliberate bet on the shared case: two machines
appending is an ordering question with an answer, two machines SETTING a status
field is data loss. The same log is what the panel renders and what `attach`
will subscribe to.

**Two axes, never one status.** `run` is the agent's lifecycle; `acknowledged`
is the person's. Collapsed into one field, either the agent clears your list or
you cannot. The verbs split the same way: an agent may report `finished`, only
a person may `acknowledge`, `cancel` or `retry`.

**The human mark is confinement, not cryptography.** An actor is an agent when
`AXON_SESSION_ID` is set (the link sets it on every confined incarnation), and a
person when the signed-in account can be read from the store. That is honest for
a confined agent, which has no credential and cannot read the store. It is NOT
proof against a process already running unconfined as this user, and the code
says so rather than implying more.

**`control/` is transport, not a domain.** It is where the socket and the
lifecycle live. Putting it beside the four would make the surface lie about
what the daemon is.

## Key Interfaces

```typescript
const axond = Axond(opts)      // server: what bin/axond.ts boots
const daemon = AxonDaemon(opts) // client: what every consumer holds

daemon.machine.state()          // hardware, budget, what is held
daemon.agents.list()            // every agent on this machine
daemon.agents.at(id)            // one instance, as a handle
daemon.models.state()           // cached weights, residency and downloads
```

## Known Debt

`models` owns acquisition, inventory, runtime installation, admission and conversational streaming.
The TUI uses `AxonDaemon().models` so inference and downloads outlive a palette session.
See [local models](src/models/README.md) for the lifecycle and worker boundaries.
`schedule` persists schedules; its execution policy is separate from model management.

~~Whisper hallucinates on silence~~ — resolved by the duty-cycle gate in
`Segments`; see `debt.md`.

**Dictation latency, measured.** A keypress cost 650ms because it loaded a 25MB
CLI bundle to write one line to a socket — and the BUILT binary was no faster
than source, so every user paid it, twice per dictation. It now goes straight to
the daemon's HTTP-on-unix protocol with `curl`: 9ms. The level meter rode a 47KB
snapshot at 2Hz; dictation now has a fast lane on the same stream, ~700 bytes at
16Hz, emitted only while recording. And transcription no longer waits for the
end: `Segments` cuts on pauses so the work happens while you speak, leaving one
tail pass. Whisper still runs on the CPU — see `debt.md`.

**Streaming is phrase-by-phrase, and deliberately not word-by-word.**
LocalAgreement — re-transcribing the open buffer and committing the prefix two
passes agree on — was built here and removed. It works, and it cannot pay for
itself on an in-process runtime: each pass is CPU-bound work in the daemon's
own thread, so it froze the event loop for one to two seconds at a time. That
starved the 16Hz level stream and the listening indicator vanished mid-sentence
on a long dictation. The arithmetic was already against it (~900ms a pass
against a cadence wanting ~400ms); what only showed up in use is that the cost
of being over budget lands on the parts that were WORKING, not on the feature
that is late. It needs an out-of-process or much faster runtime, and has
neither. Speech models now have one: Kokoro and transformers.js recognisers
each run in their own process (`src/models/hosted/`), because a recogniser
queued behind a synthesis on the daemon thread took 3.4–5.1 s instead of
~0.4 s. Two onnxruntime instances in one Bun process crash it, so these are
processes, not workers.

**Text is typed phrase by phrase, while you are still speaking.** That is only
correct because `Segments` closes a segment after observing the pause that
FOLLOWS it, so a phrase is final by construction and is never revised — nothing
typed ever has to be unwritten. A sliding-window recogniser improves its guess
as more audio arrives, which is why incremental dictation usually means
backspacing over your own output; the pause-boundary design was chosen for
accuracy and this is the second thing it buys.

**Machine probes are LAZY — building the handle runs no subprocess.**
`Hardware()` and `Identity()` used to probe at construction (`nvidia-smi` for video memory,
`ioreg` for the macOS id). `Axond()` is constructed in-process by the TUI and by every CLI
command, so `axon --version` spawned a GPU query to answer a question about a string.

It was also the thing that blocked a release. A synchronous spawn from inside a bun test
worker can wedge — the child exits, the parent never resumes — and every `apps/tui` test that
touches the CLI constructs `Axond()`. On the `axon` gate that surfaced as an eleven-minute
hang on a defunct `[nvidia-smi]`, green on one run and hung on the next with no code change
between them, while the same binary answered instantly on the host. An irreproducible red is
worse than a consistent one: it cannot gate a permanent npm publish.

The value is still read at most once and is still stable for the daemon's lifetime — it is
simply not read by callers who never ask what this machine can do. `tests/unit/lazy-probe.test.ts`
pins it by counting spawns during construction.

**Every external probe goes through `ask()`, and `ask()` never spawns
synchronously.** `machine/` asks vendor tools questions — `nvidia-smi` for GPU
memory and utilisation, `ioreg` for the macOS platform UUID. All four sites
originally used a bare `Bun.spawnSync`, which makes the calling thread hostage
to a third-party binary.

A 2s timeout on that spawn was tried first and was NOT sufficient. A worker was
later caught alive for 4h57m with `nvidia-smi <defunct>` as its child, spinning
on CPU rather than blocked: the child had exited, was never reaped, and the
parent never resumed. `spawnSync`'s `timeout` does not bound that. The blast
radius went well past the wedged suite — load average past 12, and every other
suite on the box then failing at its exact declared ceiling, which reads as a
family of unrelated flakes and blocked several release attempts.

So `ask()` answers from a per-command cache and refreshes it in the BACKGROUND
via `Bun.spawn` with an AbortSignal. A hung vendor tool now costs one stale
metric and one abandoned subprocess, never a stalled thread. The first ask for
a command reports "not answered yet" — a shape every call site already handles,
since they all read `exitCode !== 0` as "we do not know", the same answer they
give for a missing binary. A metric therefore arrives one tick late rather than
wrongly.

Two consequences worth knowing. `read()` stays SYNCHRONOUS, which is what kept
this from cascading into the admission path that must answer at an instant. And
`pending()` exists to separate "not answered yet" from "answered badly",
because `Hardware` latches its reading — caching "no GPU" from a refresh that
had not landed would be permanently wrong on a machine that has one.

**`wtype` is paced, and spawned rather than spawnSync'd.** Its keystroke delay
defaults to ZERO, which reads as a corruption bug: a window doing work per
keystroke drops and reorders them, and "Hello. Can you hear me?" arrived as
"Yllo.Cnor?". Paced at 6ms it is still instant to a reader. Asynchronous
because the daemon is single-threaded and is serving the level meter at 16Hz
while it types — a synchronous spawn froze the visualiser at exactly the moment
someone was watching it.
