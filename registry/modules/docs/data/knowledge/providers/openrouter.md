---
title: OpenRouter()
description: "Reach every model OpenRouter fronts with your own key. Costs go direct to OpenRouter at their rates, with no Axon markup."
---

# OpenRouter()

Every model OpenRouter fronts, with your own key. Costs go direct to OpenRouter at their
rates — no markup, nothing on your Axon balance.

```ts
export default defineProfile({
    providers: [OpenRouter()],
})
```

One key reaches hundreds of models across every major vendor, which makes this the widest
single provider you can declare. The tradeoff against a
[direct vendor route](/docs/v2/providers/anthropic) is an extra hop and OpenRouter's own
routing decisions between you and the model.

::TerminalImage{src="/tui/axontuimodelpaletteopenopenroutertabactive.webp" alt="TUI model palette showing OpenRouter models"}
::

## Credentials

Vaulted. Connect once from the terminal and it works on every machine you sign in from.

```bash
:provider openrouter connect      # paste your key from openrouter.ai/keys
:provider openrouter disconnect
```

The key is stored in your account vault and minted per request, so rotation never rebuilds
a driver. An `OPENROUTER_API_KEY` in the agent's environment takes precedence when set.

## Options

```ts
OpenRouter(options?: ProviderOptions)
```

| Option | Default | Description |
|---|---|---|
| `key` | vault, then `OPENROUTER_API_KEY` | Your own key, passed directly |
| `url` | OpenRouter's API | Endpoint override |
| `slots` | unbounded | Ceiling on concurrent calls |

## Model ids

OpenRouter's own `vendor/slug` form, which is also Axon's canonical id:

```ts
export default defineAgent({ model: "openrouter:anthropic/claude-sonnet-4.6" })
```

Suffixed variants (`:batch`, `:free`, `:nitro`) are OpenRouter purchasing options rather
than models, and are reachable here but on no direct vendor route.
