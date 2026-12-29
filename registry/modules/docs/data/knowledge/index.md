---
title: What is Axon?
description: A runtime for agents and the minds inside them, with a terminal on the front and a toolkit for building, running and sharing them.
---

# What is Axon?

Axon is an agent runtime with a terminal on the front of it. Install it, and you have a
working agent in the shell you already live in — one you can talk to, watch, retheme,
extend, and publish for others to build on.

::TerminalImage{src="/tui/index-conversation.webp" alt="The Axon terminal with the agent Zeno replying to a first message, offering to help build agents, configure the terminal, write code and install capabilities" priority}
::

Nothing to scaffold first. On first launch you get **Zeno**, a real agent cloned from the
registry, because an agent is the only thing that can run and a new user has none.

**[Install Axon](/docs/v2/getting-started/installation)** and you are at this screen in
about a minute.

## Learn one palette, know them all

This is the part that is hard to convey in prose and obvious in ten seconds of use. Every
list in Axon is the **same widget**: type to filter, `Space` to descend, `Tab` to
complete, `Enter` to run, `Escape` to back out. The breadcrumb always says where you are.

Press `:` for commands:

::TerminalImage{src="/tui/index-palette-command.webp" alt="The command palette showing top-level commands: open, agent, reload, init and exit, each with a description"}
::

Press `*` for models — same widget, same keys, and the query is the state, so `axon:` puts
you inside a route and `axon:anthro` narrows it:

::TerminalImage{src="/tui/index-palette-model.webp" alt="The model palette with the query axon:anthro, listing Anthropic models with context windows and input/output prices"}
::

Press `%` for the module registry — same widget again:

::TerminalImage{src="/tui/index-palette-module.webp" alt="The module install palette listing registry modules including arxiv, brave, camera, compute and discord with descriptions"}
::

Because the bindings never change shape, learning one palette teaches you all of them,
and muscle memory built on day one still works on the ones you meet in month three.
Nothing reachable from a palette destroys a conversation, so exploring is free.

**[Anatomy](/docs/v2/tui/anatomy)** has every mode key and the full command tree.

## Two doors

Most people come in through the terminal and stay there. Some are here to put an agent
inside an application. Both are first-class:

| You want | Start at |
|---|---|
| An agent in my terminal, right now | **[Terminal](/docs/v2/tui)** |
| An agent inside my app | **[`axon.stream`](/docs/v2/api#stream)** |

For the second, the whole application boundary is one call:

```ts
const { stream } = axon.stream({ prompt: [session, task] })
```

You get a stream of entries and decide what your application does with them. Context
assembly, the loop, tool dispatch, sessions, retries and policy stay inside the runtime.

The rest of this page is the first door.

## How far it goes

The terminal is the floor, not the ceiling. Each step below is optional, and each one is
reachable from the terminal you already have.

### Retheme it

`"` switches theme with live preview.

::TerminalImage{src="/tui/index-themes.webp" alt="The theme palette listing arcnight marked current, ember-theme, gruvbox, gruvbox-dark and gruvbox-light"}
::

### Extend it

Themes, commands, keybinds and status lines ship as **extensions**. Installing one is a
command, and it is live immediately — no restart, no config file to hand-edit:

::TerminalImage{src="/tui/index-extensions.webp" alt="A notification reading 'installed extension @axon/mocha-theme 1.0.4 · 39ms' with the mocha theme now present in the theme list below"}
::

Write your own in TypeScript in your profile: your commands sit in the `:` tree beside the
built-ins, indistinguishable and filterable the same way. Compose the status bars, bind
keys, add palettes of your own.

::TerminalImage{src="/tui/index-riced.webp" alt="The terminal in a Nord-toned theme with a powerline status line above the conversation showing agent, branch and uptime"}
::

**[Terminal API](/docs/v2/tui/api/tui)** · **[lines](/docs/v2/tui/api/lines)** ·
**[Profile structure](/docs/v2/tui/structure)**

### Give an agent capabilities

Integrations — GitHub, Linear, Discord, Stripe — are **modules**. One brings its typed
tools, client setup, event handling and verification with it, so `github.openPr` is a
documented call rather than another subsystem you maintain.

::TerminalImage{src="/tui/index-modules.webp" alt="The module command group showing install, update and uninstall, each acting on the running agent"}
::

Install from the terminal with `%`, or from the shell:

```bash
axon install @axon/github
```

**[Modules](/docs/v2/modules/overview)**

### Build your own agent

`:init` scaffolds one. An agent is a project folder — config, modules, prompts, tools and
source travelling together, tied to no model vendor and no host.

::TerminalImage{src="/tui/index-init-agent.webp" alt="The command palette descended into init, with the name 'henry' typed, described as 'Scaffold a new agent'"}
::

**[Your first agent](/docs/v2/getting-started/first-agent)** · **[Agent](/docs/v2/agent)**

### Author modules and cognets

A **module** is a capability other agents install. A **cognet** is the cognition itself —
the loop, the memory, the world model — swappable as a name in config, so an agent can be
upgraded without touching its code.

**[Building modules](/docs/v2/modules/building)** · **[Cognets](/docs/v2/cognets)**

### See what it actually did

`:open` puts this session's event log, its trace as a flame graph, or its engine calls
into your editor. Every tool call is visible; nothing is hidden behind a toggle you have
to know about.

::TerminalImage{src="/tui/index-open-debug.webp" alt="The open command group listing log, flame, engine and detail — the session's event log, trace flame graph, engine calls, and console panel"}
::

**[Fleet](/docs/v2/fleet/management)** — the editor side, for when a conversation needs a
debugger.

## Run it anywhere

The same base image runs your agent from a mount on any container platform, and
[`axon bundle`](/docs/v2/cli/bundle) builds a self-contained image when a mount will not do.
Wherever it runs, you attach to it the way you attach to a dev server.

**[Attaching](/docs/v2/agent/attaching)**

---

Start with **[Installation](/docs/v2/getting-started/installation)**, then build **[your
first agent](/docs/v2/getting-started/first-agent)**.
