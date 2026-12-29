---
title: ZAI()
description: "Use GLM models in Axon direct from Z.AI with your own API key. Costs go direct to the vendor, with no Axon markup."
---

# ZAI()

GLM models direct from Z.AI, with your own API key. Costs go direct to the vendor at their rates — no markup, nothing on your Axon
balance.

```ts
export default defineProfile({
    providers: [ZAI()],
})
```

Serves `z-ai/*`.

## Credentials

Set the environment variable, or pass `key` on the declaration:

```bash
ZAI_API_KEY=...
```

```ts
providers: [ZAI({ key: process.env.MY_OWN_VAR })]
```

You can also store this key in your Axon account vault through the cloud client:

```ts
await cloud.user.vault.connections.get("zai").connect({ key: apiKey })
```

A fresh host signed into the same account can use the connection. Profiles without
an explicit `providers` list discover active account connections automatically;
an explicit list continues to restrict which providers that machine uses.

Explicit keys and environment variables take precedence over the account vault.
A custom `url` requires an explicit credential. Provider SDKs ship with Axon.

## Options

```ts
ZAI(options?: ProviderOptions)
```

| Option | Default | Description |
|---|---|---|
| `key` | `ZAI_API_KEY` | Your own credential, passed directly |
| `url` | the provider's API | Endpoint override |
| `slots` | unbounded | Ceiling on concurrent calls a fanned-out role may spend here |

## Model ids

Bare GLM slugs:

```ts
export default defineAgent({ model: "zai:glm-5.3" })
```

Note the canonical vendor prefix is `z-ai` while the provider name is `zai` — the
translation is automatic.
