---
title: Anatomy
description: "The five regions of the Axon terminal, and why only the header and input bar are always on screen."
---

# Anatomy

Five regions, top to bottom. Only two are always on screen — the header and the input
bar. The rest appear when they have something to say.

::TerminalImage{src="/tui/anatomy-full.webp" alt="The full Axon TUI screen: the header at the top, the empty conversation area, the input bar, and the working directory and token count on the bottom row"}
::

## Header

The identity block. Who you are talking to, what is powering it, and where this
conversation is recorded.

::TerminalImage{src="/tui/anatomy-header.webp" alt="The TUI header showing the braille logo, agent name @axon/zeno, session id, account email, module and tool counts, and the model"}
::

| Line | What it tells you |
|---|---|
| Agent name | The focused instance — the thing your next message reaches |
| Session id | This conversation's record. Press it to open the `.jsonl` |
| Account | The signed-in profile |
| Loaded | Modules and tools the agent actually registered, and boot time |
| Model | The engine the focused agent declares — what `*` changes |

The tool count is the live manifest, not what the config asked for. If something you
wrote is missing here, it did not register and the agent cannot call it.

## Conversation

The message stream for the focused instance: what you sent, what the agent said, every
tool call it made, and any errors along the way. One instance is one continuous stream —
there are no branches to track.

::TerminalImage{src="/tui/anatomy-conversation.webp" alt="The conversation area showing a user message and the agent's reply beneath it, with the token count updated in the bar below"}
::

Tool calls render inline as they run. Nothing is hidden behind a toggle you have to know
about — the point of the interface is that you can see what the agent did.

## Status row

Appears only while something is happening. It carries the spinner and a label for the
current activity — working, rebooting, shutting down — and the update notice
when a newer Axon is available.

When nothing is in flight the row is empty, so the interface is quiet by default. It is
Axon's row, not yours — the rows you compose are [status lines](#status-lines), further
down.

## Input bar

Where you type, and the most information-dense part of the screen. The symbol on the left
is the active mode.

::TerminalImage{src="/tui/anatomy-input.webp" alt="The input bar in history mode: an up-arrow symbol on the left, the recalled message 'nice' in the box, the history list above it, and the working directory on the row beneath"}
::

The row beneath the box normally shows your working directory — but it is shared, and
several things borrow it:

| What shows | When |
|---|---|
| The path | Default |
| A notice | `tui.info` / `warn` / `error`, tinted, for a few hundred ms |
| An escape hint | A palette is open and `Escape` will back out |
| The exit ladder | `ctrl+c` was pressed and outranks everything else |

::TerminalImage{src="/tui/anatomy-notice.webp" alt="The row beneath the input bar showing a tinted 'tui.warn' notice in place of the working directory"}
::

One line, one thing at a time, and the terminal's own hints always win. A notice fired
during the exit window waits rather than displacing it.

## Palette

Opens over the input bar when you press a mode key. Type to filter, arrows to move,
`Enter` to confirm, `Escape` to cancel.

::TerminalImage{src="/tui/anatomy-palette.webp" alt="TUI command palette open above the input bar, showing a breadcrumb, filtered rows with descriptions, and the cursor on a row"}
::

Every palette is the same widget — the built-in ones and any you register have identical
row shapes, filtering and navigation. That is deliberate: a palette you write is as good
as `:`, and gets better when `:` does.

### The mode keys

You are always in a mode. The default is `normal`: type a message, press Enter, it goes
to the focused agent. Press a mode key on an **empty** input to switch; press it again,
or `Escape`, to come back.

You never have to remember them. `?` opens the same list, in the terminal, with the
symbol beside what it does:

::TerminalImage{src="/tui/anatomy-modes.webp" alt="The help palette listing the mode keys with descriptions: colon for command, slash for subagent, asterisk for model, caret for session and tilde for agent"}
::

| Key | Mode | What it opens |
|---|---|---|
| `:` | command | The `:` command tree |
| `~` | agent | Switch to an agent |
| `/` | subagent | Watch the agents yours has started |
| `^` | session | Reopen a past conversation |
| `*` | model | Set the focused agent's model |
| `%` | module | The agent's modules, and the registry |
| `>` | prompt | Insert a prompt into your message |
| `"` | theme | Switch colour theme, with live preview |
| `#` | voice | Voice input |
| `?` | help | Keyboard reference |
| `↑` | history | Previous messages (on an empty input) |

Two of these also work **mid-sentence**, because they have a coherent answer for what
happens to text already in the box: `#` appends its transcript, and `@` splices a file
path over its own trigger. The rest stay literal characters once you have started typing.

A few keys are the terminal's and cannot be rebound: `ctrl+c`, `ctrl+d`, `Escape`,
`Enter`, `Tab`, the arrows, and backspace.

### Agents, subagents, sessions

Three of those keys look similar and are not. They address three different nouns,
separated by tense:

| Key | Noun | Tense | What it is |
|---|---|---|---|
| `~` | **agent** | timeless | The project — config, tools, prompts |
| `/` | **subagent** | present | An agent yours has started, at work |
| `^` | **session** | past | A recorded conversation on disk |

The terminal has one agent on screen at a time, and each conversation with it is one session.

**`~` switches agent.** Every agent in your profile, with the one on screen marked. Selecting one stops the agent you are on and starts the new one in a
fresh conversation. If it won't start, you are handed back to the conversation you came
from. To leave an agent running instead, `:detach` closes the terminal around it.

**`/` shows who is working for it.** The agents yours has started, and any those have started,
each under whoever started it. Moving over one shows its conversation as it happens, Enter
stays on it, and Escape brings your own agent back. You watch a subagent rather than talk to
it: a message always goes to your agent. One that finishes stays listed for five minutes.

**`^` reopens the past.** The focused agent's sessions, newest last, with age and token
count. The agent you are on stops, as it does with `~`. A session still running somewhere,
left by `:detach` or open in an editor, is joined where it is. Sessions can be renamed, and a fork shows as a branch off the one it came from.

::TerminalImage{src="/tui/anatomy-sessions.webp" alt="The session palette listing sessions by age and token count, including a renamed session 'mysessionname', a running session, and a forked session shown as a branch beneath its parent"}
::

The rule that makes all of this safe to explore: **nothing reachable from a palette
destroys a conversation.** `~` and `^` stop the agent you leave, and what was said stays in
`^`, to be taken up again.

### The command tree

`Space` descends into a group and the breadcrumb tracks where you are. Rows that have a
faster keystroke say so.

| Group | Commands |
|---|---|
| `:agent` | `close` `detach` `boot` `reboot` `clear` `model` `config` `thinking` |
| `:session` | `pick` `fork` `rename` `open` |
| `:module` | `install` `update` `uninstall` |
| `:ext` | `install` `update` `uninstall` |
| `:lines` | `toggle` `on` `off` |
| `:provider` | `codex connect\|disconnect` · `openrouter connect\|disconnect` |
| `:open` | `log` `flame` `engine` |
| top level | `:init` `:reload` `:update` `:docs` `:logout` `:exit` |

`:open` needs an attached editor — it opens this session's event log, its trace as a
flame graph, or its engine calls as a buffer. See [Fleet](/docs/v2/fleet/management).

Enter runs what you **typed**, never what happens to be highlighted. Command mode's query
is a path, not a filter, so a partial like `: up` refuses rather than firing `update`.

Some rows are a **descent** rather than an action. Selecting a group rewrites the query
instead of running something, and the breadcrumb shows how deep you are. A working row
replaces the list while an async action runs, and the list returns when it settles.

## Status lines

Configurable rows of your own, between the cwd row and the voice row — and one
above the conversation if you want it.

::TerminalImage{src="/tui/anatomy-lines.webp" alt="A powerline status line beneath the input bar, carrying the agent name and git branch on the left and the account on the right"}
::

You choose what each one shows, in what order, and how it is drawn. Place a second above
the conversation and the screen is bracketed by them:

::TerminalImage{src="/tui/anatomy-lines-top.webp" alt="The same terminal with matching powerline status lines both above the conversation and below the input bar"}
::

```ts
lines.create("me:status", {
    left: ["axon:agent/name", "axon:agent/model"],
    right: ["axon:git/branch", "axon:clock"],
})

lines.set(["me:status"])
```

Nothing appears until you ask for it: a fresh terminal has none, and the lines
Axon ships are registered rather than placed. `:lines toggle` flips them without
touching your config.

The two rows Axon owns stay Axon's. The cwd/token row and the voice row are what
must always be readable, and a config that could push them off screen would be
one that hides the thing you need in order to fix it.

See [lines](/docs/v2/tui/api/lines) and
[components](/docs/v2/tui/api/components).

## Where to go next

**[Lines](/docs/v2/tui/api/lines)** — the status bar you compose.

**[Models](/docs/v2/tui/models)** — what `*` opens, and how to find a model in it.

**[Profile Structure](/docs/v2/tui/structure)** — where your config lives, and what
each file is for.
