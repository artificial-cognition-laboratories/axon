---
title: axon search
description: "axon search queries the Axon registry across every artifact kind at once, or filtered to one."
---

# axon search

Search the registry — every artifact kind at once.

```bash
axon search obsidian
axon search obsidian --modules
axon search --scope @axon --sort installs --limit 5
```

## Options

| Flag | Default | Description |
|------|---------|-------------|
| `--kind <k[,k]>` | every kind | `agent`, `module`, `cognet`, `bench`, `prompt`, `extension` |
| `--modules`, `--cognets`, … | — | Shorthand for `--kind <kind>` |
| `--scope <@who>` | — | Only artifacts under one namespace |
| `--sort <field>` | relevance | Ordering — `stars`, `installs` |
| `--limit <n>` | — | Cap the number of results |
| `--json` | `false` | Print one line of JSON to stdout and nothing else |

## Filters

| Flag | What it does |
|---|---|
| `--kind <k[,k]>` | `agent`, `module`, `cognet`, `bench`, `prompt`, `extension` |
| `--modules`, `--cognets`, … | shorthand for `--kind <kind>` |
| `--scope <@who>` | only artifacts under one namespace |
| `--sort <order>` | `relevance` (default), `stars`, `installs`, `name`, `recent` |
| `--limit <n>` | cap the results |

Kinds combine, so `--kind module,cognet` searches both.

## From a script

`--json` prints one line of JSON and nothing else:

```bash
axon search obsidian --modules --json
```

To act on a result, see [`install`](/docs/v2/cli/install) to add it to the current agent,
or [`clone`](/docs/v2/cli/clone) to copy it out as an editable project.
