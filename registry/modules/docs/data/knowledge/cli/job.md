---
title: axon job
description: "Delegate work to an agent, and manage it from the terminal."
---

# axon job

A job is one thing you want done, kept like an issue. It holds a brief that
states the task, and an append-only log of typed, authored entries — notes,
reports and their attachments — that people and agents write through the CLI.
Writing to a job is only ever a record: nothing in `axon job` starts an agent.

```bash
axon job                                      # what is still open
axon job create "the session tokens never expire"
axon job <ref>                                # show one, with its log
axon job <ref> --since 4                      # only entries after #4
axon job <ref> -ac "try the lazy check first" # append a note
axon job <ref> -ar "done: tokens now expire"  # append a report
axon job <ref> -us done                       # close it
```

## The grammar

Two rules cover the whole surface:

| Prefix | Meaning |
|---|---|
| `-u<x>` | **update** — replaces a value |
| `-a<x>` | **append** — adds an entry to the log |

The reference always sits immediately after `job`, the same way it does for
agents:

```bash
axon <ref> -p "…"
axon job <ref> -ac "…"
```

`create` and `list` are the only verbs, because they are the only two
operations with no job to name.

## The workspace

Jobs live beside the code they are about, in `.agents/work` inside the
repository. That is what makes a job travel with the checkout: clone the repo
and you have the work, its history and its evidence.

```text
.agents/work/
├── 9c533cee-….jsonl      one job, one append-only event log
├── auth-tokens.jsonl     a job created with a chosen id
└── attachments/          content-addressed, shared across jobs
```

Use `--cwd` to act on another repository's jobs:

```bash
axon job --cwd ../other-repo
axon job auth-tokens --cwd ../other-repo
```

A reference can be a full id, or any unambiguous prefix of one. An ambiguous
reference fails and lists what matched; Axon never guesses.

## Create

```bash
axon job create "the session tokens never expire"
axon job create "rewrite the ingest worker in Rust" -t "Rust ingest"
axon job create "audit the public endpoints" --agent @axon/zeno
axon job create "lint stays clean" -ui lint-health
axon job create "the layout breaks at 900px" -aa ./screenshot.png
```

The brief leads, because creating a job is the one moment where what you want
matters more than what it is called. A title is derived from the brief unless
`-t` gives one.

Creating a job records it and nothing more. No agent is started.

| Flag | Meaning |
|---|---|
| `-t <title>` | A title, instead of one derived from the brief |
| `--agent <ref>` | The agent to run, instead of the configured default |
| `--cwd <dir>` | Where the work happens |
| `-ui <id>` | A chosen id instead of a generated one |
| `-aa <file>` | Attach a file, repeatable |

### Chosen ids

`-ui` names the job, so `auth-tokens` is both its filename and its reference:

```bash
axon job create "tokens never expire" -ui auth-tokens
axon job auth-tokens -ac "found it"
```

**An id is set once and never changes.** It is the log's filename and the
address every other surface holds, so renaming one later orphans anything
pointing at it. `-ui` is available on `create` and nowhere else. Use `-ut` to
change the title, which is only a label.

## Show and list

```bash
axon job                          # open jobs
axon job list --all               # including closed
axon job list --json
axon job <ref>                    # one job, with its log
axon job <ref> --since 4          # only the entries after #4
axon job <ref> --json
```

A bare reference with no flags shows the job. Every entry is printed with its
`#seq` — its position in the append-only log, which never changes — and its
author:

```text
  #0  cody@example.com  Map the rivers
  #3  captain  phase 2: draw the network
  #4  rivers-commander  report: STATUS done …
```

`--since <seq>` prints only the entries after that one, so a reader that last
saw `#4` can come back for what is new. With `--json` the entries carry `seq`.

A job leaves the default list A job leaves the default list
when a **person** marks it done — not when an agent finishes, which is a
different thing.

## Update

```bash
axon job <ref> -ub "what the work actually is now"
axon job <ref> -ut "a clearer title"
axon job <ref> -us done
axon job <ref> -us open
```

The brief states the work **as now understood** and is meant to be rewritten as
that understanding moves. The previous wording is kept in the log, so editing
it never loses what was said before.

`-us` takes only `done` and `open`, because those are the only two states a
person declares. How a *run* is going is a fact about a process and is never
set by hand — see [Runs](#runs).

## Append

```bash
axon job <ref> -ac "try the lazy check before adding a sweeper"
axon job <ref> -an "same as -ac"
axon job <ref> -ar "STATUS done — tokens expire after 24h" -aa ./evidence.log
axon job <ref> -aa ./screenshot.png
axon job <ref> -ac "here is the failure" -aa ./run.log -aa ./trace.png
```

An entry is one of two types:

| Flag | Entry | Meaning |
|---|---|---|
| `-ac` / `-an` | **note** | Progress, evidence, a verdict, the next direction |
| `-ar` | **report** | A worker handing its result back |

**Appending never starts a run.** A note is a record filed on the job, not an
instruction to an agent. (If an Axon run happens to be blocked on a question, a
person's note is still read as the answer it was waiting for.)

`-ar` finishes the run in progress when there is one, as its outcome. With no
run in progress — the usual case — it is a report entry on the log. `-ap`
(proposal) still needs a run in progress.

`-aa` attaches a file to the entry: to the note when there is one, otherwise to
the report. It repeats, because several files can belong to one thought. With
neither, the attachment is the whole entry — sending a screenshot with nothing
to add is a normal thing to do.

Attachments are stored by the hash of their content, so the same file attached
twice is stored once, and they are committed alongside the code. A job that
travels with the checkout brings its evidence. The limit is 25MB per file.

## Authors

Every entry records who wrote it. Signed in, you are recorded as your account.
An agent names itself:

```bash
axon job <ref> -ac "verified the diff" --as captain
AXON_ACTOR=rivers-commander axon job <ref> -ar "STATUS done"
```

`--as <name>` wins over `AXON_ACTOR`. A name always records an **agent**, even
when the command runs under a person's login, so a named writer can never do
what only a person may — `--as cody -us done` is refused. Without a name,
nothing changes: a person stays a person.

## Runs

An agent's attempt at a job is a **run**, and a job may have many. A run ends
in one of two things:

| Outcome | Meaning |
|---|---|
| **proposal** | A change set out in detail, waiting for sign-off |
| **report** | What happened — work completed, scope found wrong, or a blocker it could not get past |

Only a proposal is waiting on a decision, which is what makes the difference
worth keeping.

```bash
axon job <ref> --cancel           # stop the run that is going
axon job <ref> --retry            # start another against the same job
```

These are the old dispatch path. Workflows that run their own workers and use
the job purely as a record — the Captain workflow, for one — do not use
`--retry`, `--cancel` or `--every`.

A run can also **block** mid-flight, which is different from ending: the agent
is waiting on an answer and resumes when it gets one. Reply with `-ac`.

This is the second axis, and it is deliberate. `--cancel` and `--retry` act on
a run; `-us done` is you saying you are finished with the job. An agent may
report that its work is complete, and only a person can close a job — otherwise
everything would arrive already ticked off by the thing that did it.

## Schedules

A job with a recurring trigger is standing work — the same job, with something
other than a person pulling the trigger.

```bash
axon job <ref> --every "0 3 * * *" --agent @axon/barry.mk3 -p lint-sweep
axon job <ref> --every "0 * * * *" --agent @axon/zeno -p typecheck --context recent
axon job <ref> --pause
axon job <ref> --resume
```

`--every` is a five-field cron expression. `--context` decides how much of the
job each run is told about:

| Value | Sent to the run |
|---|---|
| `brief` | The brief only — the default |
| `recent` | The brief and recent activity |
| `full` | The whole history |

`brief` is the default and is what keeps a loop affordable: a standing check
like "is coverage above 80% today" does not depend on what it was three weeks
ago, so sending the whole log would grow every run's cost forever for nothing.

Pausing suspends the trigger without losing how it was set up, which is usually
what you want — a loop you are not running now is one you will want back.

## Composing

Flags combine, and one invocation is one atomic pass:

```bash
axon job auth-tokens -ub "tokens are weak AND immortal" -ac "widened the scope" -aa ./repro.png --as captain
axon job auth-tokens -ac "good, ship it" -us done
```

They are applied in a fixed order rather than the order typed: updates, then
appends, then schedule changes, then run control, then status. So
`-ac "…" -us done` always means "say this, then close it".

## Options

| Flag | Meaning |
|---|---|
| `-ub <text>` | Replace the brief |
| `-ut <title>` | Rename the job |
| `-us <state>` | `done` closes it, `open` puts it back |
| `-ui <id>` | A chosen id — `create` only |
| `-ac <text>` | Append a note. Never starts a run |
| `-an <text>` | Same as `-ac` |
| `-ar <text>` | Append a report (or finish the run in progress) |
| `-ap <text>` | Answer the run in progress with a proposal |
| `-aa <file>` | Attach a file to the entry, repeatable |
| `--as <name>` | Record the entries as written by this agent. Falls back to `AXON_ACTOR` |
| `--since <seq>` | Show only entries after `#seq` |
| `-t <title>` | Title at creation |
| `--agent <ref>` | The agent to run |
| `--cwd <dir>` | Which repository's jobs to act on |
| `--every <cron>` | Give the job a recurring trigger |
| `-p <prompt>` | The prompt a schedule runs |
| `--context <mode>` | `brief`, `recent` or `full` |
| `--pause` / `--resume` | Suspend or restore the trigger |
| `--cancel` | Stop the current run |
| `--retry` | Start another run |
| `--all` | Include closed jobs in a list |
| `--json` | Machine-readable output |
