---
title: ecs
description: "The world, as a system sees it: query entities by component, read one value, write one entity at once."
---

# ecs

A system's view of the world. It holds exactly the components the system declared — reading or
writing anything else fails the run.

| Verb | Returns |
|---|---|
| `query` | every entity holding the components named, one row each |
| `first` | one component's value on the first entity holding it |
| `get` | one component's value on one entity |
| `set` | writes one entity's components |
| `since` | every value written to a streamed component since the system last ran |

::code-langs
#ts
```ts
// ambient — never imported
ecs.query(select: Select): Row[]
ecs.first<C>(component: C): Value<C> | undefined
ecs.get<C>(entity: string, component: C): Value<C> | undefined
ecs.set(write: Write | Write[]): void
since<C>(component: C): Written<C>[]          // on the run's argument
```
#rs
```rust
// `ecs` is bound inside every #[system] fn
ecs.query(select: Select) -> Result<Vec<Row>, Fault>
ecs.first::<T>(component) -> Result<Option<T>, Fault>
ecs.get::<T>(entity: &str, component) -> Result<Option<T>, Fault>
ecs.set(entity: &str) -> Set            // .put(component, value)? / .remove(component)?
run.since::<T>(component) -> Result<Vec<Written<T>>, Fault>
```
#py
```python
# run.ecs, on the run every system receives
run.ecs.query(components, optional=[], where={}) -> list[Row]
run.ecs.first(component, T) -> T | None
run.ecs.get(entity, component, T) -> T | None
run.ecs.set(entity) -> Set              # .put(component, value) / .remove(component)
run.since(component, T) -> list[Written[T]]
```
::

A component is named by its short name — `"pose"` — or its full name, `"body/pose"`.

## `query`

Every entity holding **all** of `components`, one row each, in entity order.

::code-langs
#ts
```ts
const rows = ecs.query({
    components: ["sight"],                      // must all be held — these decide the rows
    optional: ["depth"],                        // read when held, undefined when not
    where: { sight: { channel: "/vision" } },   // equality, as data
})

for (const row of rows) {
    row.id          // the entity
    row.sight       // its value
    row.meta.sight  // { at, rev } — when it was written, which change it is
}
```
#rs
```rust
let rows = ecs.query(Select::new(["sight"]).optional(["depth"]).with("sight", json!({ "channel": "/vision" })))?;

for row in rows {
    let sight: Sight = row.get("sight")?;
    let depth: Option<Depth> = row.maybe("depth")?;
    let at = row.meta("sight").at;
}
```
#py
```python
rows = run.ecs.query(["sight"], optional=["depth"], where={"sight": {"channel": "/vision"}})

for row in rows:
    row.id                     # the entity
    row.get("sight", Sight)    # its value
    row.meta("sight").at       # when it was written
```
::

`where` matches by value: a record on the fields given, a list element for element, anything
else exactly. A row is a copy — changing it changes nothing. Writes go through `set`.

## `first` and `get`

The common case — one value.

::code-langs
#ts
```ts
const pose = ecs.first("pose")                // undefined if no entity holds one
const room = ecs.get("room", "temperature")   // undefined if "room" holds none
```
#rs
```rust
let pose = ecs.first::<Pose>("pose")?;                       // None if no entity holds one
let room = ecs.get::<Temperature>("room", "temperature")?;   // None if "room" holds none
```
#py
```python
pose = run.ecs.first("pose", Pose)                      # None if no entity holds one
room = run.ecs.get("room", "temperature", Temperature)  # None if "room" holds none
```
::

## `set`

Writes one entity's components at once. An entity exists as soon as something is written to
it.

::code-langs
#ts
```ts
ecs.set({
    id: "self",
    components: {
        pose: next,       // a value writes
        target: null,     // null removes
    },                    // anything left out is untouched
})

ecs.set([             // several entities in one call
    { id: "left", components: { wheel: left } },
    { id: "right", components: { wheel: right } },
])
```
#rs
```rust
ecs.set("self")
    .put("pose", next)?
    .remove("target")?;

ecs.set("left").put("wheel", left)?;
ecs.set("right").put("wheel", right)?;
```
#py
```python
run.ecs.set("self").put("pose", nxt).remove("target")

run.ecs.set("left").put("wheel", left)
run.ecs.set("right").put("wheel", right)
```
::

Writing a value equal to the one held records nothing.

## `since`

For a component the system `streams`: every value written since it last ran, oldest first —
including repeats, since two equal readings are still two readings.

::code-langs
#ts
```ts
run({ since }) {
    for (const felt of since("imu")) {
        felt.entity   // who it was written to
        felt.value    // the value
        felt.at       // when
    }
}
```
#rs
```rust
for felt in run.since::<Imu>("imu")? {
    let (entity, value, at) = (felt.entity, felt.value, felt.at);
}
```
#py
```python
for felt in run.since("imu", Imu):
    felt.entity, felt.value, felt.at
```
::

## Errors

| Error | When |
|---|---|
| `ECS_UNDECLARED` | reading or writing a component the system didn't declare |
| `ECS_SHAPE` | a value that doesn't match the component's type |
| `ECS_NOT_STREAMED` | `since` on a component the system doesn't stream |

Each fails the run, and is recorded with the system, the tick and the component named.
