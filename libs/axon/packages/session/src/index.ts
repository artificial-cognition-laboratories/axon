// @arcforge/session — the durable record.
//
// A stack-wide concept, like errors and types: the kernel commits to it, the
// runtime reads it, the TUI replays it, and a cognet rehydrates from it. It
// belongs to none of them, which is why it lives here rather than inside any.
//
// `home` travels with it because the on-disk layout IS part of what a session
// is — where the log lands and how a cognet's private state is namespaced.
export { AxonSession, type AxonSessionT, type SessionBus } from "./session"
export { KernelWindow } from "./window"
export { home } from "./home"
export { header, type SessionHeader } from "./header"
export { Retention, RETENTION, type RetentionT, type Plan, type Going, type Held } from "./retention"
export { SensoryRing, SENSORY_MAX_BYTES, type SensoryRingT } from "./sensory"
export { Media, MEDIA_MAX_BYTES, type MediaT } from "./media"
export { Attachments, type AttachmentsT, type Attachment, type Attached } from "./attachments"
export { TelemetryRing, TELEMETRY_MAX_BYTES, Decoder, Encoder, type TelemetryRingT, type DecoderT, type Decoded, type Envelope } from "./telemetry"
export { BuildRecorder, span, type BuildRecorderT } from "./build"
