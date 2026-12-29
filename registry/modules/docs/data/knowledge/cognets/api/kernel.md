---
title: kernel
description: "Every verb a mind has for the world outside it: output, run, body, presence, and the rest."
---

# kernel

Everything a cognet can do outside its own world. See [Kernel](/docs/v2/cognets/concepts/kernel)
for why there is only one door.

| Verb | Does |
|---|---|
| [`output`](#output) | tells the body something |
| [`run`](#run) | runs code in the agent's sandbox |
| [`body`](#body) | what the body says it is |
| [`presence`](#presence) | whether the body is the mind's to move |
| [`scope`](#scope) | what the sandbox can run right now |
| [`base`](#base) | the user's identity text |
| [`emit`](#emit) | the mind's own telemetry |
| [`fault`](#fault) | reports a model breaking the mind's grammar |
| [`store`, `knowledge`, `memory`](/docs/v2/cognets/api/store) | what outlives a session |

::code-langs
#ts
```ts
// ambient — never imported
kernel.output(type: OutputType, data: OutputData): Promise<void>
kernel.run(code: string): Promise<RunResult>
kernel.run(code: string[]): Promise<RunResult[]>
kernel.body(): Manifest | null
kernel.presence(): Presence | null
kernel.scope(): Scope
kernel.base(): Promise<string>
kernel.emit(type: CognetEvent, data: unknown): void
kernel.fault(fault: { code: string; message: string; excerpt?: string }): Promise<void>
```
#rs
```rust
// run.kernel, inside any #[system] fn — calls (marked async) only in an async one
run.kernel.output(output: Output) -> Result<(), Fault>
run.kernel.emit(kind: &str, data: impl Serialize) -> Result<(), Fault>
run.kernel.fault(code: &str, message: &str, excerpt: Option<&str>) -> Result<(), Fault>
run.kernel.body() -> Result<Option<&Manifest>, Fault>
run.kernel.presence() -> Result<Option<&Presence>, Fault>
run.kernel.scope() -> Result<&Scope, Fault>
run.kernel.run(code: &str) -> Result<RunResult, Fault>              // async
run.kernel.run_all(code: &[&str]) -> Result<Vec<RunResult>, Fault>  // async
run.kernel.base() -> Result<String, Fault>                          // async
```
#py
```python
# run.kernel, inside any @system — awaited calls only in an async one
run.kernel.output(type, **data) -> None
await run.kernel.run(code: str) -> RunResult
await run.kernel.run(code: list[str]) -> list[RunResult]
run.kernel.body() -> Manifest | None
run.kernel.presence() -> Presence | None
run.kernel.scope() -> Scope
await run.kernel.base() -> str
run.kernel.emit(type: str, data) -> None
run.kernel.fault(code: str, message: str, excerpt: str | None = None) -> None
```
::

`output`, `emit` and `fault` need no answer, so any system may use them: in a sync system they
are made when its run lands, in order, with its writes; in an async one, as they are made.
`body`, `presence` and `scope` are as they stood when the run began. Everything else needs an
answer, so only an async system may ask — it runs beside the tick, and its writes land on a later
one. A worker system has no kernel.

## `output`

Acts on the body — one act, on one of the controls it declared. Every kind, field and control
type is on [Output](/docs/v2/cognets/api/output).

::code-langs
#ts
```ts
kernel.output("cognet:output:vector", { channel: "/wheels", values: [0.4, 0.4], basis: sensed })
```
#rs
```rust
run.kernel.output(Output::vector("/wheels", &[0.4, 0.4]).basis(sensed))?;
```
#py
```python
run.kernel.output("vector", channel="/wheels", values=[0.4, 0.4], basis=sensed)
```
::

## `run`

Runs code in the agent's sandbox, checked against its policy. **Never throws** — success and
failure both come back as a result.

::code-langs
#ts
```ts
const result = await kernel.run(`await search("arxiv", "depth estimation")`)
if (!result.ok) console.warn(result.error?.kind)   // "timeout" | "policy" | "interrupt" | "exception"

const [a, b] = await kernel.run([blockA, blockB])   // concurrent, results in order
```
#rs
```rust
let result = run.kernel.run(r#"await search("arxiv", "depth estimation")"#).await?;
if !result.ok { /* result.error.kind */ }

let results = run.kernel.run_all(&[block_a, block_b]).await?;
```
#py
```python
result = await run.kernel.run('await search("arxiv", "depth estimation")')
if not result.ok:
    result.error.kind

a, b = await run.kernel.run([block_a, block_b])
```
::

| Field | Is |
|---|---|
| `ok` | it ran, and policy refused nothing |
| `value` | what the code evaluated to |
| `stdout` | everything it printed, one entry per call |
| `error` | `{ kind, message }` when it failed |
| `denials` | calls policy refused — a block with any is not `ok` |

The kernel records the code and its result itself. The cognet writes nothing.

## `body`

What the body said it is: its senses, its controls, how its parts sit. `null` until a body is
worn. Find senses by what they are, never by channel.

::code-langs
#ts
```ts
const eye = kernel.body()?.senses.find(sense => sense.kind === "visual")
```
#rs
```rust
let eye = run.kernel.body().and_then(|body| body.senses.into_iter().find(|sense| sense.kind == "visual"));
```
#py
```python
body = run.kernel.body()
eye = next((sense for sense in body.senses if sense.kind == "visual"), None) if body else None
```
::

## `presence`

Whether the body is the mind's to move right now. `null` until the body says.

| State | Means |
|---|---|
| `embodied` | commands are applied |
| `held` | an emergency stop, a safe mode, asleep — commands are not applied |
| `overridden` | someone else is driving — commands are not applied |

Senses keep arriving in every state. `held` and `overridden` carry a `why`.

## `scope`

Every module and function the sandbox can run right now — and, under `unavailable`, what failed
to load. A mind that shows its model `unavailable` can say "I can't search arXiv right now"
instead of guessing.

## `base`

The user's identity text for this agent, rendered. `""` when there is none, never null.

## `emit`

The mind's own telemetry: recorded, shown in the debugger, never shown to the user. Types are
`cognet:*` only — a mind can't forge the kernel's events. Rarely needed: every system run and
every write is already recorded.

::code-langs
#ts
```ts
kernel.emit("cognet:log:info", { value: "map rebuilt from 412 looks" })
```
#rs
```rust
run.kernel.emit("cognet:log:info", json!({ "value": "map rebuilt from 412 looks" }));
```
#py
```python
run.kernel.emit("cognet:log:info", {"value": "map rebuilt from 412 looks"})
```
::

## `fault`

For a mind that renders a model's output: reports that the model broke the mind's grammar. The
kernel puts it in the model's next context, so the model sees its mistake and corrects. Never
shown to the user.

::code-langs
#ts
```ts
await kernel.fault({ code: "UNDECLARED_BINDING", message: "interpolated {total}, which the script never declared" })
```
#rs
```rust
run.kernel.fault("UNDECLARED_BINDING", "interpolated {total}, which the script never declared", None)?;
```
#py
```python
run.kernel.fault("UNDECLARED_BINDING", "interpolated {total}, which the script never declared")
```
::

## Errors

| Error | When |
|---|---|
| `COGNET_ACCESSED_BEFORE_LOAD` | a verb called at the top level of a file, before the mind loaded |
| `COGNET_WORKER_KERNEL` | a verb called from a worker system |
