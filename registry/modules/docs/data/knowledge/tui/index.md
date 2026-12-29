---
title: Terminal
description: "A terminal client built for running agents: every tool call visible, every conversation navigable, and almost all of it yours to change."
---

# The Axon terminal

A terminal client built for running agents. Every tool call is visible, every
conversation is navigable, every model is a few keystrokes away — and almost all of
what you see below is yours to change.

::TerminalImage{src="/tui/axon-terminal-landing.webp" alt="The Axon terminal on launch: the braille brain logo, the connected agent @axon/zeno, its model, module and tool counts, and the input bar" priority}
::

The header is the whole state of the terminal in six lines: which agent you are talking
to, the model behind it, how many modules and tools it loaded and how long that took.
The bar at the bottom holds your working directory and the token count for this
conversation.

You never install an agent to get started. On first launch the TUI ensures **Zeno**
exists — a real agent project in your profile, cloned from the registry — because an
agent is the only thing that can run, and a new user has none. Delete it and it comes
back.

::TerminalImage{src="/tui/axon-zeno-first-reply.webp" alt="Zeno replying to 'Hey zeno, im new here' with an introduction offering to help build agents and configure the terminal"}
::

Type, press Enter, and you are talking to it. That is the floor.

## Everything is a keystroke away

Press `:` on an empty input and the command tree opens. Type to narrow it, `Space` to
descend into a group, `Enter` to run.

::TerminalImage{src="/tui/axon-command-palette.webp" alt="The command palette open at the top level showing open, agent, reload, init and exit with descriptions"}
::

The tree is not a fixed menu. Commands you write in your profile sit in it beside the
built-ins, indistinguishable and filterable the same way:

::TerminalImage{src="/tui/axon-custom-command.webp" alt="The command palette filtered to 'hello', showing a user-defined hello-world command described as 'prints hello world to the screen'"}
::

Descend into `:module install` and you are browsing the registry — search, camera, a
Discord bridge — installing straight into the focused agent:

::TerminalImage{src="/tui/axon-module-install.webp" alt="The module install palette showing registry modules @axon/arxiv, brave, camera, compute and discord with their descriptions"}
::

Each palette is one key on an empty input: `~` for agents, `*` for models, `%` for
modules, `"` for themes, `?` for the full keyboard reference. The active one shows as a
symbol at the input bar, so the thing telling you what a keystroke will do is always the
thing you are typing into. **[Anatomy](/docs/v2/tui/anatomy)** has the complete list.

## Every model in one list

`*` opens every way you have to run a model, grouped by provider and priced where
pricing applies:

::TerminalImage{src="/tui/axon-model-providers.webp" alt="The model palette showing a recent model and four providers: axon (managed inference), codex (ChatGPT subscription), openrouter (your own key) and ollama (local, free)"}
::

Managed inference on your Axon ledger, your existing ChatGPT subscription, your own
OpenRouter key, or models running locally on your machine for nothing. Switching is
picking a different row. **[Models](/docs/v2/tui/models)** covers connecting each one.

## Many agents, many conversations

`~` lists every agent in your profile and shows which are already running:

::TerminalImage{src="/tui/axon-agents-palette.webp" alt="The agents palette listing @axon/zeno with '1 running' beside it, plus @cody/barry.mk3, @cody/dave, @axon/fragcheck and others"}
::

One agent can have many instances running at once, and each writes its own session to
disk. `/` switches between the live ones, `^` reopens a past one. Nothing reachable from
a palette destroys a conversation — `:agent close` is the only verb that ends one, which
is what makes all of this safe to explore.

## Make it yours

`"` opens the theme palette and previews as you move:

::TerminalImage{src="/tui/axon-theme-palette.webp" alt="The theme palette listing arcnight marked current, ember-theme, gruvbox, gruvbox-dark and gruvbox-light"}
::

Themes ship as extensions, so installing one is a command and the new theme is in the
list the moment it lands — no restart, no config file to edit:

::TerminalImage{src="/tui/axon-theme-extension-installed.webp" alt="A notification reading 'installed extension @axon/mocha-theme 1.0.4 · 39ms' above the theme palette with mocha now focused in the list"}
::

The rows above the input bar are yours too. They are **[lines](/docs/v2/tui/api/lines)** —
you choose which appear, in what order, and how they are drawn:

::TerminalImage{src="/tui/axon-lines-powerline.webp" alt="The terminal with a powerline status line below the input bar showing the agent name, git branch, uptime and account"}
::

Put one above the conversation as well, and the terminal starts to look like a cockpit:

::TerminalImage{src="/tui/axon-lines-top-and-bottom.webp" alt="The same terminal with matching powerline bars both above the conversation and below the input bar"}
::

Powerline arrows, rounded caps, square blocks, or no glyphs at all. Pick a theme, pick a
style, compose your own rows — and it stops looking like anyone else's:

::TerminalImage{src="/tui/axon-riced-nord.webp" alt="The terminal in a cool Nord-toned theme with a rounded powerline bar above the conversation"}
::

::TerminalImage{src="/tui/axon-riced-gruvbox.webp" alt="The terminal in warm Gruvbox greens with a rounded powerline bar beneath the input, showing agent, branch and uptime"}
::

Same terminal, three configs. All of it is [TypeScript in your
profile](/docs/v2/tui/structure) — reloaded with `:reload`, no restart.

## What's next

**[Anatomy](/docs/v2/tui/anatomy)** — the screen region by region, and every mode key.

**[Models](/docs/v2/tui/models)** — one searchable list of every way to run a model.

**[Profile Structure](/docs/v2/tui/structure)** — where your config lives on disk.

**[lines](/docs/v2/tui/api/lines)** · **[components](/docs/v2/tui/api/components)** —
compose the status bars above.

**[API](/docs/v2/tui/api/tui)** — the formal reference for the ten globals.
