---
title: Codex()
description: "Use OpenAI models in Axon through a ChatGPT Plus or Pro subscription — no API key and no per-token cost."
---

# Codex()

OpenAI's models through a ChatGPT Plus or Pro subscription. No API key, no per-token cost
— you are billed by OpenAI exactly as you already are, and Axon takes nothing.

```ts
export default defineProfile({
    providers: [Codex()],
})
```

The catalogue is **per-account**: `chatgpt.com` reports what your own subscription can
run, so two people declaring `Codex()` may see different models. Not being connected is an
absent entitlement rather than an error — you simply get no Codex routes.

::TerminalImage{src="/tui/axonmodelpaletteopencodextab.webp" alt="TUI model palette on the OpenAI tab showing Codex models"}
::

## Credentials

OAuth, vaulted. Connect once and it works on every machine you sign in from.

```bash
:provider codex connect       # opens a browser to approve
:provider codex disconnect
```

Refresh is the vault's job and is invisible to you — there is nothing to reconnect unless
you explicitly disconnect. Only a narrow, short-lived token ever reaches an agent; refresh
material never leaves the vault.

## Options

```ts
Codex(options?: ProviderOptions)
```

| Option | Default | Description |
|---|---|---|
| `slots` | unbounded | Ceiling on concurrent calls |
| `key` | — | Not used. Codex is OAuth, not a key |
| `url` | — | Not used |

## Model ids

Bare OpenAI slugs, as your subscription reports them:

```ts
export default defineAgent({ model: "codex:gpt-5.6-terra" })
```

## The Codex program

If `codex` is installed on the machine and signed in, Axon also finds it by itself: nothing
to declare or connect. The two are different ways to the same models.

| | Connected account | Installed program |
|---|---|---|
| Fills | raw model access (`chat@1`) | a conversation the model holds itself (`converse@1`) |
| Memory and loop | the agent's | Codex's |
| Codex's own tools | none | its shell, its edits, its web search and your MCP servers |
| Signed in through | Axon | `codex` |

Every step the program means to take is put to the agent's policy first. A step the policy
refuses is not taken, and a Codex that cannot ask is not started. Its desktop, browser and
plugin tools are off.

A cognet that wants only the program's thinking turns the rest off:

```ts
uses: {
    main: { interface: "converse@1", tools: false },
}
```

## Not the same as OpenAI()

[`OpenAI()`](/docs/v2/providers/openai) is the API platform, billed per token against an
API key. This is the consumer subscription. Same vendor, different product, different
bill — and only this one has a per-account catalogue.
