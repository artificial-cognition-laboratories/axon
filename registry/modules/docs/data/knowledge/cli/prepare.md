---
title: axon prepare
description: "axon prepare readies the project in the current directory, detecting whether it is an agent, module, cognet or benchmark."
---

# axon prepare

Prepare the project at the current directory. Axon detects whether it is an
agent, module, cognet, or benchmark project and runs that project's preparation
step; there is no separate publish-specific prepare command or `axon module prepare` to
remember.

```bash
axon prepare
```

For an agent, preparation installs declared modules, compiles its cognet, and
regenerates the authoring types. Modules and cognets regenerate their own static
type frame; benchmarks prepare their test workspace. Generated files are
project-specific and live in the project's ignored build directory.

Run it after changing declared modules, tools, prompts, or the cognet to refresh
the local authoring surface before development or publishing.

```bash
axon install @acme/github   # change the current agent project
axon prepare                # refresh that project's generated output
```

## Options

| Flag | Default | Description |
|------|---------|-------------|
| `--frozen` | `false` | Assert the tree already matches the manifest; fail on drift instead of reconciling |
| `--json` | `false` | Print one line of JSON to stdout and nothing else |
