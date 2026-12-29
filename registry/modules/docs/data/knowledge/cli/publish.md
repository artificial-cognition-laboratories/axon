---
title: axon publish
description: "axon publish sends the project in the current directory to the Axon registry, detecting its kind automatically."
---

# axon publish

Publish the project in the current directory to the registry.

```bash
axon publish
```

Axon detects the kind — module, cognet, bench, prompt or extension — and publishes it
accordingly. There is no kind to name, which is why one verb covers all of them.

```bash
cd my-tool
axon prepare      # regenerate types first
axon publish
```

Requires [`axon login`](/docs/v2/cli/login). The package identity comes from the project's
`package.json`, and the scope must be one you own.

**Agents publish too.** `axon publish` from an agent folder puts it in the registry, where
others install it or [`axon clone`](/docs/v2/cli/clone) a copy to edit.

The explicit form acts on one kind from anywhere:

```bash
axon module publish
axon cognet publish
axon ext publish
```

See [Overview](/docs/v2/cli) for the shared `init` → `prepare` → `publish`
grammar.

## Options

| Flag | Default | Description |
|------|---------|-------------|
| `--json` | `false` | Print one line of JSON to stdout and nothing else |
