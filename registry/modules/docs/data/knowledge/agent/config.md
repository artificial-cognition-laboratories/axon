---
title: axon.config.ts
description: "axon.config.ts declares what capabilities an agent loads and what its capsule may do — the one file Axon explicitly reads at boot."
---

# axon.config.ts

Every agent has one. It declares what capabilities the agent loads and what the capsule
is allowed to do. Everything else in the folder is discovered automatically — this is the
one file Axon explicitly reads at boot.

```ts
export default defineAgent({
    modules: [
        "@axon/fs",
        ["@axon/github", { owner: "acme", repo: "backend" }],
    ],

    policy: {
        fs:      { read: ["./**"], write: ["./src/**"], deny: [".env"] },
        net:   { allow: ["api.github.com:443"] },
        shell: { allow: ["git", "bun"], args: { git: { deny: ["push --force*"] } } },
    },

    workspace: true,
})
```

Everything in one TypeScript file means the agent is readable at a glance, and one changed
file is one diff to review. It also means config can hold **real logic** — the `escalate`
callback does pattern matching and context-sensitive decisions that a JSON file could not
express.

## model

Which model drives the agent's cortex. A **string**, and that model or none.

```ts
export default defineAgent({
    model: "codex:gpt-5.6-terra",   // a specific route
    // model: "gpt-5.6-terra",      // whichever route supplies it
})
```

Where the user's providers cannot supply it, the agent still starts, and each message is
refused with the reason until another model is chosen. It never goes to a model or a
provider nobody asked for. Leave this out of an agent you publish for others, unless they
are sure to have the model.

Applies to the cognet's **primary role only**. Which model fills a percept or compression
role is resolution's business; choosing those by hand is the wiring Axon exists to
abolish.

Most agents omit this too. Declare it when the agent genuinely reads better on a
particular model.

## providers

Where inference comes from. **Most agents declare nothing here** — and that is the
intended state.

A user's providers live on their **profile**, and every agent they run inherits them:

```ts
// ~/.axon/profiles/<you>/profile.config.ts — the inference you HAVE
export default defineProfile({
    providers: [Axon(), Codex(), Ollama()],
})
```

```ts
// axon.config.ts — usually nothing at all
export default defineAgent({})
```

That split is what makes installing an agent a **download rather than a setup**. The user
says what they have; the cognet says what roles it needs; the runtime matches them at
boot. There is deliberately no way to say "use this model for that role" — a role name
belongs to one brain's private vocabulary, and typing it into a profile would couple a
user's machine to the internals of whatever cognet they happen to run.

An agent declares `providers:` only for a source its user would **not otherwise have** —
a self-hosted endpoint it ships against, a local daemon it assumes:

```ts
export default defineAgent({
    providers: [Ollama({ url: "http://box.local:11434" })],
})
```

**Additive, never a replacement.** The agent's entries are appended after the profile's
and deduplicated by provider name, first wins. An installed agent can add a source; it can
never displace or remove one, because the machine belongs to the person running it — an
agent quietly rerouting their inference is the failure this split exists to prevent.

A profile that has never declared `providers:` gets the managed route (`Axon()`), which
needs no setup beyond being signed in. An explicitly **empty** array is a real answer and
is honoured: the boot then fails loudly, naming the roles nothing could fill.

See [engines](/docs/v2/providers) for every option each factory takes.

::alert{type="warning"}
**`engine:` is removed.** It named one model for the whole agent, which could not survive
a cognet declaring several roles — and it put the choice in the wrong place besides.
Replace `engine: Codex({ model: "gpt-5.6-terra" })` with `model: "codex:gpt-5.6-terra"`,
and move the source itself to your profile's `providers:`.
::

## modules

The capabilities this agent loads. An array of entries: a module name, or a
`[module, options]` tuple.

```ts
export default defineAgent({
    modules: [
        "@axon/fs",                                            // no options
        ["@axon/github", { owner: "acme", repo: "backend" }],  // with options
        ["@axon/slack",  { channel: "#eng-alerts" }],
    ],
})
```

A local module's config can be imported directly instead of named:

```ts
import DiscordModule from "../modules/discord/module.config"

modules: [[DiscordModule, { mentionOnly: true }]]
```

Options are validated against the module's declared schema and passed to its `setup()` as
`ctx.options`. **A missing required option fails boot** with a clear error.

Only put configuration the module declares as an option here. Not secrets — those belong
in `.env`. Not logic — modules handle their own setup.

This block applies to modules already present in `modules/`. To add one:

```bash
axon install @acme/github
```

That copies the source in and patches `axon.config.ts` with any policy the module needs.
See [`axon install`](/docs/v2/cli/install).

## policy

What the agent process may do — filesystem, network, commands, plus resource limits
and an `escalate` callback for decisions that need context.

```ts
export default defineAgent({
    policy: {
        fs: {
            // Only these exist inside the box — nothing to deny, because
            // anything ungranted is already absent.
            read:  ["./src"],
            write: ["./src"],
        },
        net:   { allow: ["api.github.com:443"] },
        shell: { allow: ["git", "bun"], args: { git: { deny: ["push --force*"] } } },
    },
})
```

**A missing block means unrestricted access in that domain** — no `fs` block and the
capsule reads and writes anywhere. For production agents, always declare explicit rules.

[policy](/docs/v2/agent/policy) is the full reference: every field, both enforcement
layers, escalation, and the profile ceiling that sits above this block.

## server

The agent's HTTP server — what `axon dev` and a container serve: the framework's `/_axon/*`
surface and your own `server/api/` routes. It has **no built-in auth**. `axon dev` binds to
this machine only; `axon dev --expose` serves every interface, so put your own gate in
front of it (a reverse proxy, or a check in your routes) before you do.

## workspace

```ts
export default defineAgent({ workspace: true })
```

Opts the agent into the nearest `.agents/` folder up the directory tree. Axon walks upward
from the working directory, finds the workspace layer, and merges its tools, prompts,
scripts and modules into the agent's runtime. See [Workspace
Agents](/docs/v2/workspace).

## Environment

Environment variables are **not** declared here. The agent's `.env` is the source of
truth, like any other project — putting a key there is the explicit act of granting the
agent that key. Which vars the capsule can actually see is a
[policy](/docs/v2/agent/policy#env) question. See [Environment &
Secrets](/docs/v2/agent/environment).
