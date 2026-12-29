---
title: Output
description: "kernel.output — every act a mind takes: its four kinds, their fields, and the controls a body declares."
---

# Output

A mind acts with `kernel.output`. It is never refused: the kernel records it and passes it to the
body, which clamps it to the control's limits. From a sync system, outputs are made when the run
lands, in the order they were made, with its writes; from an async one, as they are made.

::code-langs
#ts
```ts
kernel.output<K extends OutputType>(type: K, data: OutputData[K]): Promise<void>
```
#rs
```rust
run.kernel.output(output: Output) -> Result<(), Fault>
```
#py
```python
run.kernel.output(type: str, **data) -> None
```
::

## `Output`

::code-langs
#ts
```ts
type OutputData = {
    "cognet:output:text": { channel: string; content: string; format?: "json" | "markdown"; chunk?: Chunk }
    "cognet:output:audio": { channel: string; ref: Ref; transcript?: string; durationMs?: number; chunk?: Chunk }
    "cognet:output:visual": { channel: string; ref: Ref; kind: "image" | "video"; caption?: string; chunk?: Chunk }
    "cognet:output:vector": {
        channel: string
        values: number[]
        unit?: string
        units?: string[]
        labels?: string[]
        profile?: string
        basis?: number
        chunk?: Chunk
    }
}

type Chunk = { of: string; final?: boolean }
type Ref = { uri: string; mime: string; bytes?: number }
```
#rs
```rust
impl Output {
    pub fn text(channel: &str, content: &str) -> Output
    pub fn audio(channel: &str, r#ref: Ref) -> Output
    pub fn visual(channel: &str, r#ref: Ref, kind: VisualKind) -> Output
    pub fn vector(channel: &str, values: &[f64]) -> Output

    // optional fields, chained
    pub fn format(self, format: TextFormat) -> Output
    pub fn transcript(self, text: &str) -> Output
    pub fn caption(self, text: &str) -> Output
    pub fn units(self, units: &[&str]) -> Output
    pub fn labels(self, labels: &[&str]) -> Output
    pub fn profile(self, profile: &str) -> Output
    pub fn basis(self, sensed: f64) -> Output
    pub fn chunk(self, of: &str, last: bool) -> Output
}
```
#py
```python
# type, then the fields as keywords
run.kernel.output("text", channel=..., content=..., format=None, chunk=None)
run.kernel.output("audio", channel=..., ref=..., transcript=None, duration_ms=None, chunk=None)
run.kernel.output("visual", channel=..., ref=..., kind=..., caption=None, chunk=None)
run.kernel.output("vector", channel=..., values=..., unit=None, units=None, labels=None,
                        profile=None, basis=None, chunk=None)

class Chunk: of: str; final: bool = False
```
::

### Fields

| Field | Kinds | Is |
|---|---|---|
| `channel` | all | the control it drives. Required — never defaulted |
| `content` | text | the text |
| `format` | text | `json` or `markdown`; absent is plain prose |
| `ref` | audio, visual | where the bytes are |
| `transcript` | audio | what it says |
| `caption` | visual | what it shows |
| `kind` | visual | `image` or `video` |
| `values` | vector | one act: every component of the control, in the order it declared them |
| `unit`, `units`, `labels`, `profile` | vector | as on a [stimulus](/docs/v2/cognets/api/input#fields) |
| `basis` | vector | the `sensed` stamp of the newest reading this was decided on |
| `chunk` | all | `{ of, final }` — part of a longer output: same `of` on every part, `final` on the last |

## Examples

::code-langs
#ts
```ts
// drive two wheels — one act, both at once
await kernel.output("cognet:output:vector", { channel: "/wheels", values: [0.4, 0.4], basis: sensed })

// say something, streamed
await kernel.output("cognet:output:text", { channel: "/chat", content: "On my ", chunk: { of: "reply-7" } })
await kernel.output("cognet:output:text", { channel: "/chat", content: "way.", chunk: { of: "reply-7", final: true } })
```
#rs
```rust
run.kernel.output(Output::vector("/wheels", &[0.4, 0.4]).basis(sensed))?;

run.kernel.output(Output::text("/chat", "On my ").chunk("reply-7", false))?;
run.kernel.output(Output::text("/chat", "way.").chunk("reply-7", true))?;
```
#py
```python
run.kernel.output("vector", channel="/wheels", values=[0.4, 0.4], basis=sensed)

run.kernel.output("text", channel="/chat", content="On my ", chunk=Chunk(of="reply-7"))
run.kernel.output("text", channel="/chat", content="way.", chunk=Chunk(of="reply-7", final=True))
```
::

## `Control`

What the body declares about each control, from [`kernel.body()`](/docs/v2/cognets/api/kernel#body)
`.controls`. A mind can only drive what is listed.

::code-langs
#ts
```ts
type Control = VectorControl | TextControl | AudioControl

type VectorControl = {
    kind: "vector"
    channel: string
    profile?: string
    frame?: string
    components: ControlComponent[]
    lapse: Lapse
    rate?: number
    trajectory?: { points: number; interpolation: "step" | "linear" }
}
type TextControl = { kind: "text"; channel: string; profile?: string }
type AudioControl = { kind: "audio"; channel: string; profile?: string; sampleRate: number; channels: number }

type ControlComponent = {
    name: string
    unit: string
    range?: [number, number]
    categories?: string[]
    interface: "switch" | "axis" | "choice" | "position" | "velocity" | "effort"
    joint?: string
    slew?: number
}

type Lapse =
    | { kind: "release"; after: number }
    | { kind: "keep" }
    | { kind: "behaviour"; after: number; name: string; describe: string }
```
#rs
```rust
pub enum Control {
    Vector(VectorControl),
    Text { channel: String, profile: Option<String> },
    Audio { channel: String, profile: Option<String>, sample_rate: u32, channels: u32 },
}

pub struct VectorControl {
    pub channel: String,
    pub profile: Option<String>,
    pub frame: Option<String>,
    pub components: Vec<ControlComponent>,
    pub lapse: Lapse,
    pub rate: Option<f64>,
    pub trajectory: Option<Trajectory>,
}

pub struct ControlComponent {
    pub name: String,
    pub unit: String,
    pub range: Option<[f64; 2]>,
    pub categories: Option<Vec<String>>,
    pub interface: Interface,
    pub joint: Option<String>,
    pub slew: Option<f64>,
}

pub enum Interface { Switch, Axis, Choice, Position, Velocity, Effort }
pub enum Lapse { Release { after: f64 }, Keep, Behaviour { after: f64, name: String, describe: String } }
```
#py
```python
Control = VectorControl | TextControl | AudioControl

class VectorControl:
    channel: str
    profile: str | None
    frame: str | None
    components: list[ControlComponent]
    lapse: Lapse
    rate: float | None
    trajectory: Trajectory | None

class ControlComponent:
    name: str
    unit: str
    range: tuple[float, float] | None
    categories: list[str] | None
    interface: str          # "switch" | "axis" | "choice" | "position" | "velocity" | "effort"
    joint: str | None
    slew: float | None

class Lapse: kind: str; after: float | None; name: str | None; describe: str | None
```
::

| Field | Is |
|---|---|
| `channel` | where outputs for it go |
| `frame` | whose axes its values are in — a part of the body, or a place |
| `components` | each value in `values`, in order |
| `lapse` | what the body does when outputs stop |
| `rate` | how often the body reads it — outputs sent faster are superseded unseen |
| `trajectory` | it takes up to `points` timed points, held (`step`) or moved towards (`linear`) |

### `interface`

| Value | Driven as |
|---|---|
| `switch` | on or off |
| `axis` | −1 to 1 |
| `choice` | an index into `categories` |
| `position` | a target, in its `unit` |
| `velocity` | a speed, in its `unit` |
| `effort` | a force or torque, in its `unit` |

A component's `range` and `slew` — the most it may change in a second — are enforced by the body.

### `lapse`

| Kind | After `after` ms with no output |
|---|---|
| `release` | every component lets go: off, zero, limp |
| `keep` | the last output stays applied — targets only, never a velocity or effort |
| `behaviour` | the body runs a behaviour of its own, `name`, described in `describe` |

## Skills

A task the body can carry out — walk to a place, craft a tool — is a **skill**, not an output.
It goes through `kernel.run`, checked against policy, and answers with progress and a result.
A control loop never uses `kernel.run`.
