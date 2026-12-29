---
title: kernel.store
description: "What outlives a tick: the session's history, a private cache, published knowledge, and the mind's own databases."
---

# kernel.store

Four places a mind keeps things beyond the world. They differ in what losing them costs.

| | Holds | Lose it and |
|---|---|---|
| `store.session` | everything that happened this session — read-only | can't; it's the record |
| `store` | a private cache, keyed by name | rebuild it from the session |
| `knowledge` | readable material, published with the agent | real data is lost |
| `memory` | the mind's own databases — what it learned | what it learned is lost |

::code-langs
#ts
```ts
kernel.store.session.get(opts?: { after?: number }): readonly Entry[]
kernel.store.get(key: string): Promise<Value | null>
kernel.store.set(key: string, value: Value): Promise<void>

kernel.knowledge.list(opts?: { match?: string; limit?: number }): Promise<KnowledgeEntry[]>
kernel.knowledge.read(name: string): Promise<string>
kernel.knowledge.write(name: string, content: string): Promise<void>
kernel.knowledge.remove(name: string): Promise<void>

kernel.memory.connect(name: string): Connection
```
#rs
```rust
run.kernel.store.session(after: Option<u64>) -> Result<Vec<Entry>, Fault>     // async
run.kernel.store.get::<T>(key: &str) -> Result<Option<T>, Fault>             // async
run.kernel.store.set(key: &str, value: impl Serialize) -> Result<(), Fault>  // async

run.kernel.knowledge.list(matching: Option<&str>, limit: Option<usize>) -> Result<Vec<KnowledgeEntry>, Fault>  // async
run.kernel.knowledge.read(name: &str) -> Result<String, Fault>                // async
run.kernel.knowledge.write(name: &str, content: &str) -> Result<(), Fault>    // async
run.kernel.knowledge.remove(name: &str) -> Result<(), Fault>                  // async

run.kernel.memory.connect(name: &str) -> Result<Connection, Fault>           // async
```
#py
```python
await run.kernel.store.session.get(after: int | None = None) -> list[Entry]
await run.kernel.store.get(key: str) -> object | None
await run.kernel.store.set(key: str, value) -> None

await run.kernel.knowledge.list(match: str | None = None, limit: int | None = None) -> list[KnowledgeEntry]
await run.kernel.knowledge.read(name: str) -> str
await run.kernel.knowledge.write(name: str, content: str) -> None
await run.kernel.knowledge.remove(name: str) -> None

await run.kernel.memory.connect(name: str) -> Connection
```
::

## `store.session` — the record

Every entry this session, in order. Read-only, forever: a mind can't rewrite its history.
Pass `after` to read only what's new since the last entry you saw.

::code-langs
#ts
```ts
let seen = 0
for (const entry of kernel.store.session.get({ after: seen })) {
    fold(entry)
    seen = entry.time.seq
}
```
#rs
```rust
for entry in run.kernel.store.session(Some(seen)).await? {
    fold(&entry);
    seen = entry.time.seq;
}
```
#py
```python
for entry in await run.kernel.store.session.get(after=seen):
    fold(entry)
    seen = entry.time.seq
```
::

## `store` — a cache

Private to the mind, last write wins, atomic per key. `get` returns `null` when a key is
absent *or* unreadable — either way, the fix is the same: rebuild it from the session.
Deleting the cache is always safe.

::code-langs
#ts
```ts
await kernel.store.set("checkpoint", { seq: seen, summary: summary })
const saved = await kernel.store.get("checkpoint")
```
#rs
```rust
run.kernel.store.set("checkpoint", &Checkpoint { seq: seen, summary }).await?;
let saved: Option<Checkpoint> = run.kernel.store.get("checkpoint").await?;
```
#py
```python
await run.kernel.store.set("checkpoint", {"seq": seen, "summary": summary})
saved = await run.kernel.store.get("checkpoint")
```
::

In TypeScript, keys are typed by declaring them once:

```ts
declare global {
    interface CognetStoreSchema {
        checkpoint: { seq: number; summary: string }
    }
}
```

## `knowledge` — published material

Readable files the mind consults and maintains — notes, docs, data — published with the agent.
**Not a cache**: writes are atomic, and reading a name that doesn't exist throws.

::code-langs
#ts
```ts
const found = await kernel.knowledge.list({ match: "deploy", limit: 40 })
const text = await kernel.knowledge.read("axon/deploy.md")
await kernel.knowledge.write("notes/incident.md", summary)
```
#rs
```rust
let found = run.kernel.knowledge.list(Some("deploy"), Some(40)).await?;
let text = run.kernel.knowledge.read("axon/deploy.md").await?;
run.kernel.knowledge.write("notes/incident.md", &summary).await?;
```
#py
```python
found = await run.kernel.knowledge.list(match="deploy", limit=40)
text = await run.kernel.knowledge.read("axon/deploy.md")
await run.kernel.knowledge.write("notes/incident.md", summary)
```
::

An entry has a `name`, a `description` (`""` when none), its `size`, and a `path` to open it
with. Names are identifiers, not paths — one that would escape the store throws. `list` is
ordered by name; `match` filters on name and description.

The kernel has no search. How a mind recalls is part of the mind.

## `memory` — the mind's databases

Says where a named database lives. The mind brings its own database engine and opens it there,
usually from a [plugin](/docs/v2/cognets/folder/plugins) at boot.

::code-langs
#ts
```ts
const connection = kernel.memory.connect("long-term")
// { type: "sqlite", path } | { type: "remote", url, token? } | { type: "memory" }
```
#rs
```rust
let connection = await run.kernel.memory.connect("long-term").await?;
```
#py
```python
connection = await run.kernel.memory.connect("long-term")
```
::

Never rebuildable, never published. Write when the mind learns something — not on the way out.

## Errors

| Error | When |
|---|---|
| `KNOWLEDGE_NOT_FOUND` | reading a name that doesn't exist |
| `KNOWLEDGE_ESCAPE` | a name that would resolve outside the store |
| `MEMORY_NAME_INVALID` | a database name that isn't one lowercase word |
