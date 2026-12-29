---
title: The console
description: "The Fleet console opens on whatever you click — an agent, a live instance or a finished session — with six ways of reading it."
---

# The console

Click anything — an agent, a live instance, a finished session — and the console opens on
it. The top half is what you selected. The bottom half is six ways of reading it.

::TerminalImage{src="/fleet/fleet-overview.webp" alt="An instance selected in Fleet: its identity above the console, with the Logs, Events, I/O, Capsule, Trace and Engine tabs below"}
::

## The subject

The header names what you are looking at and links into it.

| | |
|---|---|
| **Session** | The `.jsonl` this run is writing, or wrote |
| **PID** · **Started** | Live instances only — the process and its uptime |
| **Config** | `axon.config.ts`, as it was booted |
| **Boot** | `src/boot.vue`, with an action to render it as the model saw it |
| **Tools** | `src/tools`, with an action to open the generated tool scope |

A badge says which kind of subject it is: **running** for a live instance, **ended** for a
finished session. The fields shift with it — a session has no pid, because there is no
process left to name.

Those links matter more than they look. When a run goes wrong, the next question is almost
always *what was this agent configured with?* — and the answer is one click from the
thing that went wrong, rather than a hunt through the file tree.

## Six panes

| Pane | Reads |
|---|---|
| **Logs** | What the process wrote, as a terminal would show it |
| **[Events](/docs/v2/fleet/debugging/events)** | Everything that happened, in order |
| **[I/O](/docs/v2/fleet/debugging/io)** | The sensory timeline — stimuli in, output and actions out |
| **Capsule** | What ran in the sandbox, and what policy allowed |
| **[Trace](/docs/v2/fleet/debugging/trace)** | The same run laid against time |
| **[Engine](/docs/v2/fleet/debugging/engine)** | What the model actually received |

They are not summaries. Each is the session's `.jsonl` read a different way, which is why
none of them can disagree with another.

## Live and finished are one interface

Every pane reads from a **source** — a running instance, or a session file on disk. That
is the whole difference, and it is invisible in the panes themselves.

A finished session is not a lesser view. It is the same file the live view was tailing,
which stopped appending. **A run you missed is as debuggable as one you were watching**,
which means reproducing a bug is never a prerequisite for looking at it.

## It works for any agent

The panes read `kernel:*` telemetry — the runtime's own meter around every engine call,
tool and command. Nothing from inside a cognet.

So a custom cognet gets the same Trace and the same Engine view as a stock one, and never
has to know a debugger exists.

---

**[Events](/docs/v2/fleet/debugging/events)** — what happened.
**[I/O](/docs/v2/fleet/debugging/io)** — what it was receiving.
**[Trace](/docs/v2/fleet/debugging/trace)** — where the time went.
**[Engine](/docs/v2/fleet/debugging/engine)** — why it did that.
