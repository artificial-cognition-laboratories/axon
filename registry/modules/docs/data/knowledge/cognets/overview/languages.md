---
title: Three languages
description: The same mind, written in TypeScript, Rust or Python — one world underneath.
---

# Three languages

Every part of a cognet can be written in TypeScript, Rust or Python. Not three APIs — one,
spoken three ways. Pick the language each part is best written in, or write the whole mind in
the one you know.

This page builds a mind that follows a person with its head. Switch language on any example;
the choice sticks.

::flow{caption="follow"}
---
steps:
  - { kind: io, label: camera, note: from the body }
  - { kind: component, label: picture }
  - { kind: system, label: detect, lang: py }
  - { kind: component, label: people }
  - { kind: system, label: track, lang: rs }
  - { kind: component, label: target }
  - { kind: system, label: look, lang: ts }
  - { kind: io, label: neck, note: to the body }
---
::

## The types

Declared once, in whichever language you like. `axonl prepare` generates the other two, so
every system sees the same `People` and `Target`, natively.

::code-langs
#ts
```ts
// types/follow/follow.components.ts
interface Sighting {
    x: f64
    y: f64
    width: f64
    height: f64
    confidence: f32
}

/** Everyone seen in the newest picture. */
export interface People {
    boxes: Sighting[]
    sensed: f64
}

/** The person being followed, smoothed over time. */
export interface Target {
    x: f64
    y: f64
    sensed: f64
}
```
#rs
```rust
// types/follow/follow.components.rs
struct Sighting {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub confidence: f32,
}

/// Everyone seen in the newest picture.
pub struct People {
    pub boxes: Vec<Sighting>,
    pub sensed: f64,
}

/// The person being followed, smoothed over time.
pub struct Target {
    pub x: f64,
    pub y: f64,
    pub sensed: f64,
}
```
#py
```python
# types/follow/follow.components.py
class _Sighting:
    x: float
    y: float
    width: float
    height: float
    confidence: float


class People:
    """Everyone seen in the newest picture."""
    boxes: list[_Sighting]
    sensed: float


class Target:
    """The person being followed, smoothed over time."""
    x: float
    y: float
    sensed: float
```
::

## Detect

Asks a detector to find people. The cognet declares it needs `detect@1` under the name
`people` — never which model; the agent decides what fills it.

```ts
// cognet.config.ts
uses: { people: { interface: "detect@1" } },
```

::code-langs
#ts
```ts
// src/follow/detect.system.ts
export default defineSystem({
    reads: ["picture"],
    writes: ["people"],

    async run() {
        const [self] = ecs.query({ components: ["picture"] })
        if (!self) return

        const boxes = await services.people.detect({ picture: self.picture, labels: ["person"] })
        ecs.set({ id: "self", components: { people: { boxes: boxes, sensed: self.picture.sensed } } })
    },
})
```
#rs
```rust
// src/follow/detect.system.rs
use cognet::prelude::*;
use crate::schema::follow::follow::People;
use crate::schema::sense::sense::Picture;

#[system(reads = ["picture"], writes = ["people"])]
async fn detect(run: &mut Run) -> Result<(), Fault> {
    let Some(picture) = ecs.first::<Picture>("picture")? else { return Ok(()) };

    let boxes = run.services.people.detect(&picture, &["person"]).await?;
    ecs.set("self").put("people", People { boxes: boxes, sensed: picture.sensed })?;
    Ok(())
}
```
#py
```python
# src/follow/detect.system.py
from cognet import system, Run
from schema.follow.follow import People
from schema.sense.sense import Picture


@system(reads=["picture"], writes=["people"])
async def detect(run: Run) -> None:
    picture = run.ecs.first("picture", Picture)
    if picture is None:
        return

    boxes = await run.services.people.detect(picture, labels=["person"])
    run.ecs.set("self").put("people", People(boxes=boxes, sensed=picture.sensed))
```
::

## Track

Follows the most confident person, smoothed so the head doesn't jitter. Pure arithmetic — the
kind of system Rust is best at, when it runs every tick.

::code-langs
#ts
```ts
// src/follow/track.system.ts
const SMOOTHING = 0.3

export default defineSystem({
    reads: ["people"],
    recalls: ["target"],
    writes: ["target"],

    run() {
        const [self] = ecs.query({ components: ["people"] })
        const best = self?.people.boxes.toSorted((a, b) => b.confidence - a.confidence)[0]
        if (!self || !best) return

        const last = ecs.query({ components: ["target"] })[0]?.target
        const next = last
            ? { x: last.x + (best.x - last.x) * SMOOTHING, y: last.y + (best.y - last.y) * SMOOTHING }
            : { x: best.x, y: best.y }

        ecs.set({ id: "self", components: { target: { ...next, sensed: self.people.sensed } } })
    },
})
```
#rs
```rust
// src/follow/track.system.rs
use cognet::prelude::*;
use crate::schema::follow::follow::{People, Target};

const SMOOTHING: f64 = 0.3;

#[system(reads = ["people"], recalls = ["target"], writes = ["target"])]
fn track(run: &mut Run) -> Result<(), Fault> {
    let Some(people) = ecs.first::<People>("people")? else { return Ok(()) };
    let Some(best) = people.boxes.iter().max_by(|a, b| a.confidence.total_cmp(&b.confidence)) else { return Ok(()) };

    let next = match ecs.first::<Target>("target")? {
        Some(last) => Target {
            x: last.x + (best.x - last.x) * SMOOTHING,
            y: last.y + (best.y - last.y) * SMOOTHING,
            sensed: people.sensed,
        },
        None => Target { x: best.x, y: best.y, sensed: people.sensed },
    };

    ecs.set("self").put("target", next)?;
    Ok(())
}
```
#py
```python
# src/follow/track.system.py
from cognet import system, Run
from schema.follow.follow import People, Target

SMOOTHING = 0.3


@system(reads=["people"], recalls=["target"], writes=["target"])
def track(run: Run) -> None:
    people = run.ecs.first("people", People)
    if people is None or not people.boxes:
        return
    best = max(people.boxes, key=lambda box: box.confidence)

    last = run.ecs.first("target", Target)
    if last is None:
        nxt = Target(x=best.x, y=best.y, sensed=people.sensed)
    else:
        nxt = Target(
            x=last.x + (best.x - last.x) * SMOOTHING,
            y=last.y + (best.y - last.y) * SMOOTHING,
            sensed=people.sensed,
        )

    run.ecs.set("self").put("target", nxt)
```
::

## Look

Turns the target into a command for the neck.

::code-langs
#ts
```ts
// src/follow/look.system.ts
export default defineSystem({
    reads: ["target"],

    async run() {
        const [self] = ecs.query({ components: ["target"] })
        if (!self) return

        await kernel.output("cognet:output:vector", {
            channel: "/neck",
            values: [self.target.x - 0.5, self.target.y - 0.5],
        })
    },
})
```
#rs
```rust
// src/follow/look.system.rs
use cognet::prelude::*;
use crate::schema::follow::follow::Target;

#[system(reads = ["target"])]
async fn look(run: &mut Run) -> Result<(), Fault> {
    let Some(target) = ecs.first::<Target>("target")? else { return Ok(()) };

    run.kernel.output("/neck", &[target.x - 0.5, target.y - 0.5])?;
    Ok(())
}
```
#py
```python
# src/follow/look.system.py
from cognet import system, Run
from schema.follow.follow import Target


@system(reads=["target"])
async def look(run: Run) -> None:
    target = run.ecs.first("target", Target)
    if target is None:
        return

    run.kernel.output("/neck", [target.x - 0.5, target.y - 0.5])
```
::

## What the engine did

- **Ordered them.** `detect`, then `track`, then `look` — from the reads and writes alone.
- **Ran each where it belongs.** Python in its own process, so a slow model never holds up a
  tick. Rust in-process, its arrays crossing as memory, not copies.
- **Recorded all of it.** The debugger answers the same questions whatever language a system
  is written in:

```bash
$ axonl debug perf
{"ok":true,"data":{"systems":[
  {"system":"follow/detect","meanMs":18.2,"p95Ms":24, …},
  {"system":"follow/track","meanMs":0.04,"p95Ms":0.07, …},
  {"system":"follow/look","meanMs":0.11,"p95Ms":0.2, …}
], …}}
```
