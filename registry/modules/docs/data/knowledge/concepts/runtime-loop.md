---
title: The Runtime Loop
description: "What happens between your message and the agent's answer: the model is told what is new, runs code in the agent, and goes on until it is done."
---

# The Runtime Loop

When you call `axon.request()` or `axon.stream()`, or type in the terminal, the agent has to
think: tell a model what you said, run what it asks for, show it what came back, and decide when
it is done. That is the part of the platform you never write.

It belongs to the agent's [cognet](/docs/v2/cognets). This page describes the default one,
`@axon/default-mk2`.

## One turn

1. **Say** — what is new goes to the model. The first time, so do the agent's identity, the
   functions it can call and a listing of its knowledge.
2. **Answer** — the model's text streams to you as it is written.
3. **Act** — when the model wants something done, it [runs code](/docs/v2/concepts/agent-output)
   in the agent, under its policy. The result goes back to the model and the turn goes on.
4. **End** — the turn is over when the model answers without asking for anything more.

You can speak while it works. What you say reaches the model inside the turn it is in, and does not
start a second one. With nothing said and nothing under way, the agent does not run at all.

## Who holds the conversation

Some models come as a program that keeps its own conversation, and brings its own tools for files
and commands. Codex is one. Every other model is sent the conversation each time, and Axon keeps
it, runs its code and sums up what no longer fits in the model's window.

The agent cannot tell which it has, and nor do you need to. The conversation is on your machine
either way, so you can change model between turns and go on where you were.

## When it goes wrong

A provider that drops a call is tried again, as long as nothing of the reply has been shown yet. One that stays silent is
given up on. When a turn cannot go on, you are told why in a line, and a request made from code
throws that error. It never comes back as an empty answer.

## What you don't configure

Step limits, retries, summing up and knowing when to stop are not settings. They are engineering problems
with improving answers, and an agent gets the improvement with a new version of its cognet.

## Everything is on the record

What was said, what ran, what came back and what each call cost are written to the session's trace
in `.agent/data/sessions/`.

---

**[Agent Output](/docs/v2/concepts/agent-output)** — why an agent acts by writing TypeScript.

**[Cognets](/docs/v2/cognets)** — how to write a different mind altogether.
