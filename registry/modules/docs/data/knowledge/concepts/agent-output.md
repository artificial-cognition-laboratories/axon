---
title: Agent Output
description: "Axon agents act by writing TypeScript instead of calling a list of tools one at a time, and what that removes from the system."
---

# The agent speaks TypeScript

Most agents are given a list of tools. The model names one, fills in its arguments as JSON, waits,
and does it again. An agent with fifty tools carries fifty schemas, and a job that takes ten calls
takes ten trips.

An Axon agent has one way to act: it writes TypeScript, and the agent runs it.

## Two things it can do

**Say something.** Ordinary Markdown, streamed to you as it is written.

**Run code.** One tool, `run`, which takes TypeScript and gives back the value of its last expression,
or its error. A model with no support for tools writes the code between `<run>` tags instead.

A model that comes as a program of its own, like Codex, also has that program's tools for files and
commands. `run` is how it reaches what only your agent can do.

## Tools are functions

Every function your agent exports from `src/tools/`, and every one its modules add, is told to the
model as a TypeScript declaration:

```ts
/** Read a file as UTF-8 text. */
declare function read(path: string): Promise<string>
```

The model writes code against those types. When it runs, those are your functions. There is no
schema to write or keep in step: the signature, the types and the comment you wrote are what the model
reads.

## Work composes

Because the output is code, one run can do a great deal:

```ts
const [src, pkg, config] = await Promise.all([
    fs.read("src/index.ts"),
    fs.read("package.json"),
    fs.read("axon.config.ts"),
])
src
```

Reads in parallel, conditions, loops, several steps in one go. The agent only needs another run
when what comes back decides what to do next. Variables it declares stay for the next run.

## Where it runs

On your machine, in the agent's own process, under the policy in `axon.config.ts`. `fs.read` reads
a real file and `process.run("bun test")` runs a real command. A call the policy does not allow is refused before
it happens, and the model is told so in words it can act on.

## When code fails

An error is an answer like any other. It goes back to the model, which puts the code right or tries
something else.

---

**[The Agent's World](/docs/v2/concepts/agents-world)** — everything the code can reach.

**[Structured Output](/docs/v2/concepts/structured-output)** — ask for a value instead of prose.
