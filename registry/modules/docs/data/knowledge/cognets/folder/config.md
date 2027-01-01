---
title: cognet.config.ts
description: What the mind needs from the runtime — how it wakes, how many cores, which services.
---

# cognet.config.ts

What the mind tells the runtime before the first tick. Not what it does — its systems say
that — but how it wakes, how much of the machine it may use, and what services it needs.

```ts
export default defineCognet({
    mode: { kind: "continuous", hz: 20 },
    threads: "auto",
    uses: {
        depth: { interface: "depth-metric@1", optional: true },
    },
})
```

`defineCognet` is ambient. Only `mode` is required. This file is always TypeScript, whatever
the systems are written in.

| Field | Means |
|---|---|
| `mode` | how the mind wakes — see below |
| `threads` | cores for worker systems: `"auto"`, or a number. `0` runs them on the main thread |
| `uses` | the services it needs, by interface — see [Services](/docs/v2/cognets/concepts/services) |
| `suggests` | providers it recommends for those uses |
| `wakeOn` | which stimuli wake an invocation mind — absent, all of them |
| `streams` | which streams reach the mind, by channel: `["/screen"]` takes that and `/screen/2`, `[]` takes none — absent, all of them |
| `maxTicksPerWake` | a ceiling on one wake, for minds that must settle in known steps |
| `abi` | refuse kernels this mind wasn't tested against |

## `mode`

```ts
mode: { kind: "continuous", hz: 20 }   // ticks on its own clock — a body, a robot
mode: { kind: "reactive" }             // ticks when something arrives or its work comes back — hears while it thinks
mode: { kind: "invocation" }           // ticks when something arrives, until it settles — one message at a time
```

Set `hz` by the fastest sense worth reacting to. Slower rhythms are the mind's own, written as
components its systems run on.

## `threads`

Results never depend on it: systems only run in parallel where they share nothing. So
`threads: 0` computes the same mind, one system at a time — the first thing to try when a
worker system misbehaves.

## What isn't here

No name or version — those are in `package.json`. No paths, providers or model ids — a use names an interface, and the agent grants what fills it. The
config says what the mind needs; the machine decides how to provide it.
