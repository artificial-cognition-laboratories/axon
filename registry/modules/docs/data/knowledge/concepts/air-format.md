---
title: AIR Format
description: "AIR — Agent Intermediate Representation — is a provider-independent format a cognet can use to build a model's context window from the session log."
---

# AIR Format

AIR — Agent Intermediate Representation — is a format for building the context window sent to a
model out of what is in an agent's session log. It is open, independent of any provider, and
ships as `@arcforge/air`.

**You never write AIR for an agent.** What a model is told is the cognet's business, and a cognet
chooses its own way of telling it. The default cognet, `@axon/default-mk2`, does not use AIR's
document: it [talks with the model](/docs/v2/concepts/runtime-loop) in ordinary messages. This page is for
people writing a cognet that keeps its own context, and for reading the sessions of one that does.

## Why a format

Model APIs expect a flat array of messages. That shape comes from chat products. It has no place
for typed tools, a causal timeline, the state of the world or a contract for the answer. AIR gives
those a place, and renders the same log to the same document every time.

## Structure

A rendered document is a sequence of blocks in a fixed order:

| Block | What it holds |
|---|---|
| `<meta>` | How to read the document, and what time it is |
| `<scope>` | TypeScript declarations for everything the model can call |
| `<system>` | The agent's identity and instructions, from its `boot.vue` and prompts |
| `<contract>` | The forms the model may answer in |
| `<timeline>` | Everything that has happened, in order |

## The timeline

The timeline is a causal sequence, not a chat log: what was said, the code that ran, and what came
back, each where it happened.

```xml
<timeline>
    <user id="u1">
        what port is the dev server on?
    </user>

    <agent>
        <typescript id="e1">
            const config = await fs.read("vite.config.ts")
            config
        </typescript>
    </agent>

    <stdout for="e1" ok="true">
        export default { server: { port: 5173 } }
    </stdout>

    <agent>
        <text>
            5173.
        </text>
    </agent>
</timeline>
```

## Using it in a cognet

A cognet that wants to hold its own context asks for raw model access, with `chat@1` in its
[`uses`](/docs/v2/cognets/api/services), renders with `Air()`, and parses the reply with the same
instance's parser.

---

**[Agent Output](/docs/v2/concepts/agent-output)** — why an agent acts by writing TypeScript.
