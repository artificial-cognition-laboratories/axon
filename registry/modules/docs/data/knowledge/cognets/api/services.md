---
title: services
description: "Every use a cognet declares, as a typed handle: available, describe, and the interface's own calls."
---

# services

One handle per use a system declares in `uses`, named by the use and typed by its interface.
See [Services](/docs/v2/cognets/concepts/services) for what a use is.

::code-langs
#ts
```ts
// on the run — one field per use its system declares in `uses`
run.services.<use>.available: boolean
run.services.<use>.describe(): Description<Interface>
run.services.<use>.<method>(...): Promise<Answer>               // a call
run.services.<use>.<method>(...): AsyncIterable<Event>         // a stream
run.services.<use>.<method>(): Session                         // a session
```
#rs
```rust
// run.services, generated from the cognet's uses
run.services.<use>.available() -> Result<bool, Fault>
run.services.<use>.describe() -> Result<Description, Fault>
run.services.<use>.<method>(...) -> Result<Answer, Fault>              // async — a call
run.services.<use>.<method>(...) -> impl Stream<Item = Result<Event, Fault>>   // a stream
run.services.<use>.<method>() -> Result<Session, Fault>                // a session
```
#py
```python
# run.services, generated from the cognet's uses
run.services.<use>.available -> bool
run.services.<use>.describe() -> Description
await run.services.<use>.<method>(...) -> Answer      # a call
async for event in run.services.<use>.<method>(...)   # a stream
run.services.<use>.<method>() -> Session              # a session
```
::

A system holds only the uses it names in `uses`; reaching another is an error in the editor, and refused
by name if it runs. The
contracts themselves are written with [interfaces](/docs/v2/cognets/api/interfaces).

`available` and `describe()` are state — as they stood when the run began — so any system may
read them. Calls, streams and sessions need an answer, so only an `async` system makes them.

## Declaring

```ts
// cognet.config.ts
uses: {
    <use>: {
        interface: "<name>@<major>",
        optional?: boolean,          // absent: required
        requires?: { … },            // bounds on what describe() reports
        model?: "<id>" | ["<id>", …], // the model that fills it, or candidates in order
        primary?: boolean,           // the use the user's model picker changes
        parallel?: number,           // the most calls it would make at once
    },
},
suggests: {
    <use>: "<provider package>",
},
```

| Field | Means |
|---|---|
| `interface` | the contract, by name and major version |
| `optional` | the mind runs without it. A required use with nothing to fill it fails before the mind starts |
| `requires` | bounds on the provider's `describe()` — `{ context: { min: 100_000 } }`, or a value it must equal |
| `model` | the model that fills it, by the registry's id — `"anthropic/claude-haiku-4.5"`. A list is candidates in order: the first that one of the user's routes carries is bound, and nothing outside the list is. It names the model, never who serves it. The user's grant, and their pick for the primary, override it. Only for an interface the machine's engines serve |
| `primary` | the use the user's model picker changes. At most one per cognet; a use named `main` is primary when none says so |
| `parallel` | the most calls it would make at once. A request, not a minimum: a machine with fewer slots answers them in turn, and `describe().slots` says how many it got |
| `suggests` | a provider the cognet recommends, fetched at `axonl prepare`, offered to the agent |

## `available`

Whether the use is filled right now. It can change while the mind runs — read it on every run
that needs it.

::code-langs
#ts
```ts
if (!run.services.depth.available) return
```
#rs
```rust
if !run.services.depth.available()? { return Ok(()) }
```
#py
```python
if not run.services.depth.available:
    return
```
::

## `describe()`

What the granted provider is — never which provider it is. Every interface declares
`describe()`, and what it returns.

::code-langs
#ts
```ts
const { context, slots } = run.services.main.describe()
```
#rs
```rust
let described = run.services.main.describe()?;
```
#py
```python
described = run.services.main.describe()
```
::

## A call — `chat@1`'s `request`, `depth-metric@1`'s `estimate`

::code-langs
#ts
```ts
const depth = await run.services.depth.estimate(picture)
const reply = await run.services.main.request({ messages: messages })
```
#rs
```rust
let depth = run.services.depth.estimate(&picture).await?;
let reply = run.services.main.request(&messages).await?;
```
#py
```python
depth = await run.services.depth.estimate(picture)
reply = await run.services.main.request(messages=messages)
```
::

Arrays cross as memory, whatever language the provider is in.

## A stream — `chat@1`'s `stream`

::code-langs
#ts
```ts
for await (const event of run.services.main.stream({ messages: messages })) {
    if (event.type === "text") show(event.text)
}
```
#rs
```rust
let mut events = run.services.main.stream(&messages);
while let Some(event) = events.next().await {
    if let ChatEvent::Text(text) = event? { show(&text) }
}
```
#py
```python
async for event in run.services.main.stream(messages=messages):
    if event.type == "text":
        show(event.text)
```
::

## A session — `voice-activity@1`'s `open`

A session keeps state between pushes. Push in order; `reset` starts again; `close` lets it go.
A session is machinery, not a belief — the system that feeds it holds it.

::code-langs
#ts
```ts
const vad = run.services.vad.open()
const speaking = await vad.push(frame)
await vad.close()
```
#rs
```rust
let mut vad = run.services.vad.open()?;
let speaking = vad.push(&frame).await?;
vad.close();
```
#py
```python
vad = run.services.vad.open()
speaking = await vad.push(frame)
vad.close()
```
::

## A handle — `segment@1`'s `encode`

An opaque reference to something the provider keeps. Pass it back to the same use; release it
when done.

::code-langs
#ts
```ts
const encoded = await run.services.segment.encode(picture)
const mask = await run.services.segment.mask(encoded, { point: [120, 80] })
await encoded.release()
```
#rs
```rust
let encoded = run.services.segment.encode(&picture).await?;
let mask = run.services.segment.mask(&encoded, Prompt::point(120.0, 80.0)).await?;
encoded.release()?;
```
#py
```python
encoded = await run.services.segment.encode(picture)
mask = await run.services.segment.mask(encoded, point=(120, 80))
encoded.release()
```
::

A handle ends when it is released, when the provider behind the use changes, or when the run
that made it ends — whatever a run still holds when it ends is released for it.

## Errors

A refusal carries the provider's reason under a structured code, the same in every language.

| Error | When |
|---|---|
| `SERVICE_UNAVAILABLE` | a call to a use that is not available — ask `available` first |
| `SERVICE_REFUSED` | the provider refused: a policy, a limit, a cost |
| `SERVICE_FAILED` | the provider failed to answer |
| `SERVICE_INVALID` | an argument the interface does not accept |
| `SERVICE_HANDLE_ENDED` | a handle used after it was released, its provider changed, or its run ended |
| `SERVICE_LIMIT` | the agent's grant refused it: a cost or rate limit was reached |
