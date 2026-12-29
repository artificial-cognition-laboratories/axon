---
title: Input
description: "Stimulus — every reading a mind receives: its four kinds, their fields, and the senses a body declares."
---

# Input

A system receives stimuli by declaring `stimuli` as a read. It gets every stimulus since it last
ran, oldest first.

::code-langs
#ts
```ts
defineSystem({
    reads: ["stimuli"],
    run({ stimuli }: { stimuli: Stimulus[] }) {},
})
```
#rs
```rust
#[system(reads = ["stimuli"])]
fn feel(run: &mut Run) -> Result<(), Fault> {
    let stimuli: Vec<Stimulus> = run.stimuli;
    Ok(())
}
```
#py
```python
@system(reads=["stimuli"])
def feel(run: Run) -> None:
    stimuli: list[Stimulus] = run.stimuli
```
::

## `Stimulus`

::code-langs
#ts
```ts
type Stimulus =
    | { type: "cognet:stimulus:text"; time: Time; data: TextStimulus }
    | { type: "cognet:stimulus:audio"; time: Time; data: AudioStimulus }
    | { type: "cognet:stimulus:visual"; time: Time; data: VisualStimulus }
    | { type: "cognet:stimulus:vector"; time: Time; data: VectorStimulus }

type TextStimulus = { channel: string; content: string; format?: "json" | "markdown" }
type AudioStimulus = { channel: string; ref: Ref; transcript?: string; durationMs?: number; sensed?: number }
type VisualStimulus = { channel: string; ref: Ref; kind: "image" | "video"; caption?: string; sensed?: number }
type VectorStimulus = {
    channel: string
    values: number[]
    unit?: string
    units?: string[]
    labels?: string[]
    profile?: string
    sensed?: number
}

type Ref = { uri: string; mime: string; bytes?: number }
type Time = { ms: number; seq: number }
```
#rs
```rust
pub enum Stimulus {
    Text(TextStimulus),
    Audio(AudioStimulus),
    Visual(VisualStimulus),
    Vector(VectorStimulus),
}

pub struct TextStimulus { pub channel: String, pub content: String, pub format: Option<TextFormat>, pub time: Time }
pub struct AudioStimulus { pub channel: String, pub r#ref: Ref, pub transcript: Option<String>, pub duration_ms: Option<f64>, pub sensed: Option<f64>, pub time: Time }
pub struct VisualStimulus { pub channel: String, pub r#ref: Ref, pub kind: VisualKind, pub caption: Option<String>, pub sensed: Option<f64>, pub time: Time }
pub struct VectorStimulus {
    pub channel: String,
    pub values: Vec<f64>,
    pub unit: Option<String>,
    pub units: Option<Vec<String>>,
    pub labels: Option<Vec<String>>,
    pub profile: Option<String>,
    pub sensed: Option<f64>,
    pub time: Time,
}

pub struct Ref { pub uri: String, pub mime: String, pub bytes: Option<u64> }
pub struct Time { pub ms: f64, pub seq: u64 }
```
#py
```python
Stimulus = TextStimulus | AudioStimulus | VisualStimulus | VectorStimulus

class TextStimulus:   channel: str; content: str; format: str | None; time: Time
class AudioStimulus:  channel: str; ref: Ref; transcript: str | None; duration_ms: float | None; sensed: float | None; time: Time
class VisualStimulus: channel: str; ref: Ref; kind: str; caption: str | None; sensed: float | None; time: Time

class VectorStimulus:
    channel: str
    values: list[float]
    unit: str | None
    units: list[str] | None
    labels: list[str] | None
    profile: str | None
    sensed: float | None
    time: Time

class Ref:  uri: str; mime: str; bytes: int | None
class Time: ms: float; seq: int
```
::

### Fields

| Field | Kinds | Is |
|---|---|---|
| `channel` | all | the sense it came from, as the body declared it |
| `sensed` | audio, visual, vector | when it was measured, ms on the **body's** clock. Absent when the body can't say — then it was sensed when it arrived |
| `time` | all | when it arrived: `ms`, and `seq`, its place in the session |
| `content` | text | the text |
| `format` | text | `json` or `markdown`; absent is plain prose |
| `ref` | audio, visual | where the bytes are — never the bytes |
| `transcript` | audio | what was said, when the body already knew |
| `durationMs` | audio | how long it is |
| `kind` | visual | `image` or `video` |
| `caption` | visual | what it shows, when the body already knew |
| `values` | vector | one reading: every number sensed in the same instant |
| `unit` | vector | the unit, when every number shares one |
| `units` | vector | each number's unit — same length as `values` |
| `labels` | vector | each number's name — same length as `values` |
| `profile` | vector | the convention it follows, such as `sensor_msgs/Imu` — advisory |

Units are SI: metres, seconds, radians.

## Example

::code-langs
#ts
```ts
run({ stimuli }) {
    for (const stimulus of stimuli) {
        if (stimulus.type !== "cognet:stimulus:vector" || stimulus.data.channel !== "/imu") continue
        const [ax, ay, az, gx, gy, gz] = stimulus.data.values
        const sensed = stimulus.data.sensed ?? stimulus.time.ms
        // …
    }
}
```
#rs
```rust
for stimulus in run.stimuli {
    let Stimulus::Vector(reading) = stimulus else { continue };
    if reading.channel != "/imu" { continue }
    let sensed = reading.sensed.unwrap_or(reading.time.ms);
    // …
}
```
#py
```python
for stimulus in run.stimuli:
    if not isinstance(stimulus, VectorStimulus) or stimulus.channel != "/imu":
        continue
    sensed = stimulus.sensed if stimulus.sensed is not None else stimulus.time.ms
    # …
```
::

## `Sense`

What the body declares about each sense, from [`kernel.body()`](/docs/v2/cognets/api/kernel#body)
`.senses`. Find senses here by `kind` and `profile`, never by a channel you assumed.

::code-langs
#ts
```ts
type Sense = VectorSense | VisualSense | AudioSense | TextSense

type SenseBase = { channel: string; frame?: string; rate?: number; profile?: string }
type VectorSense = SenseBase & { kind: "vector"; components: Component[] }
type VisualSense = SenseBase & { kind: "visual"; width: number; height: number; lens: Lens; pixel: Pixel }
type AudioSense = SenseBase & { kind: "audio"; sampleRate: number; channels: number }
type TextSense = SenseBase & { kind: "text" }

type Component = { name: string; unit: string; range?: [number, number]; noise?: number; categories?: string[] }
type Pixel = { kind: "colour" } | { kind: "depth"; range: number } | { kind: "measure"; unit: string; range?: [number, number] }
```
#rs
```rust
pub enum Sense {
    Vector { base: SenseBase, components: Vec<Component> },
    Visual { base: SenseBase, width: u32, height: u32, lens: Lens, pixel: Pixel },
    Audio { base: SenseBase, sample_rate: u32, channels: u32 },
    Text { base: SenseBase },
}

pub struct SenseBase { pub channel: String, pub frame: Option<String>, pub rate: Option<f64>, pub profile: Option<String> }
pub struct Component { pub name: String, pub unit: String, pub range: Option<[f64; 2]>, pub noise: Option<f64>, pub categories: Option<Vec<String>> }
```
#py
```python
Sense = VectorSense | VisualSense | AudioSense | TextSense

class VectorSense: channel: str; frame: str | None; rate: float | None; profile: str | None; components: list[Component]
class VisualSense: channel: str; frame: str | None; rate: float | None; profile: str | None; width: int; height: int; lens: Lens; pixel: Pixel
class AudioSense:  channel: str; frame: str | None; rate: float | None; profile: str | None; sample_rate: int; channels: int
class TextSense:   channel: str; frame: str | None; rate: float | None; profile: str | None

class Component: name: str; unit: str; range: tuple[float, float] | None; noise: float | None; categories: list[str] | None
```
::

| Field | Is |
|---|---|
| `channel` | where its stimuli arrive |
| `frame` | whose axes its numbers or picture are in — a part of the body, or a place. Absent for what has no direction |
| `rate` | readings a second, nominal. Every reading carries its own `sensed` |
| `profile` | the convention its readings follow |
| `components` | vector: each number in `values`, in order — its `name`, `unit` (SI, or `category`), `range`, and `noise`: one standard deviation, what an estimator weighs it by |
| `width`, `height` | visual: size in pixels |
| `lens` | visual: how the picture lies on the world — `perspective`, `orthographic` or `polar` |
| `pixel` | visual: what a pixel measures — `colour`, `depth` (metres, up to `range`), or a `measure` |
| `sampleRate`, `channels` | audio: samples a second, and how many channels |
