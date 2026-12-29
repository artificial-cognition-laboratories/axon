---
title: Fleet
description: "Axon Fleet is a VS Code extension showing every agent, every running process and every conversation on disk, with a full model-level debugger."
---

::FleetInstall
::

# Fleet

**Axon Fleet** is the editor half of Axon: a VS Code extension that puts every agent you
have, every process running right now, and every conversation on disk in the sidebar —
with a debugger that shows you exactly what the model was sent.

::TerminalImage{src="/fleet/fleet-overview.webp" alt="Axon Fleet in VS Code: the sidebar drawers on the left, a selected instance's identity above the console, and the event log filling the editor area" priority}
::

## Install

[Install for VS Code](vscode:extension/arclabs.axon-fleet) opens the editor straight at
the extension. Or from a shell:

```bash
code --install-extension arclabs.axon-fleet
```

It is also on the
[marketplace](https://marketplace.visualstudio.com/items?itemName=arclabs.axon-fleet).

Then open the **Axon** icon in the Activity Bar. Your agents are read from disk, so they
are listed before anything is running — nothing to configure and no account needed to
start looking around.

Fleet needs [Axon](/docs/v2/getting-started/installation) on your machine. It reads the
same local runtime the terminal does, so if `axon` works, this works.

## Source, live, history

Three drawers, and the split is the whole model:

| Drawer | Answers |
|---|---|
| **Agents** | what I have |
| **Instances** | what is running |
| **Sessions** | what has run |

Every row is one click to the same place — the console, pointed at that thing. There is
no folder to expand first and nothing nested except subagents, which are nested because
the runtime nested them.

**[The drawers](/docs/v2/fleet/drawers)** covers each one.

## The console

Selecting anything opens six views over that run. They are not summaries — they are the
session's `.jsonl`, rendered.

**Events** is what happened, in order. **Trace** is the same run laid against time.
**Engine** is what the model actually received. **Logs**, **I/O** and **Capsule** cover
process output, the sensory timeline, and what ran inside the sandbox.

**[The console](/docs/v2/fleet/debugging/console)** · **[The engine
pane](/docs/v2/fleet/debugging/engine)**

## Live and finished are one interface

Every pane reads from a **source**: a running instance, or a session file on disk. A
finished run opens with the same tabs, the same filters, the same everything.

That is deliberate, and it is why Sessions is a drawer rather than an archive. Debugging
a run that ended is the same act as watching one that has not — so it should not be a
different screen, and reproducing a bug should never be a prerequisite for looking at it.

## It joins runs, it does not own them

Start an agent from a terminal and it appears in **Instances**. Nothing had to launch it
from here.

Every booted agent registers itself on the machine, and the CLI, the terminal and this
extension all read that same registry. None of them owns the fleet — they observe one.
That is what **Open in TUI** on an instance row does: your terminal jumps to that
conversation, in the session it was already in.

It works the other way too. From a conversation, `:open log`, `:open flame` and
`:open engine` put that pane in front of you, pointed at the run you are having. See
[Terminal](/docs/v2/tui).

## The registry, in the sidebar

Browse and install agents, modules, cognets, prompts, benches and extensions without
leaving the editor.

::TerminalImage{src="/fleet/fleet-registry.webp" alt="The Registry drawer with a search box, kind filters, and result cards showing publisher, version, stars and an install action"}
::

Filter by kind, search, install into the agent you are working on.

## What it reads

Your machine. Agents from disk, processes from the local registry, sessions from each
agent's `data/sessions`. **Nothing is uploaded.** An Axon account is needed for the
registry; everything else works signed out.

---

**[The drawers](/docs/v2/fleet/drawers)** — Agents, Instances and Sessions, row by row.

**[The console](/docs/v2/fleet/debugging/console)** — six panes over one run.
