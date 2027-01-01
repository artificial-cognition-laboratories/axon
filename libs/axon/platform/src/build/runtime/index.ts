// runtime — every agent running on this machine.
// Runtime() is the module's single entry point.

export { Runtime, type RuntimeT } from "./runtime"
export { Escalations, type EscalationsT, type EscalationHandler } from "./escalations"
export { Resolve, type ResolveT, type ResolvedAgent, type RefKind } from "./resolve"
export { isLinked, isRemote, type InstanceT, type InstanceSource, type RemoteTarget, type SpawnOpts } from "./instances"
export type { AgentT, LinkedRuntime } from "./agent"
export { KernelWindow } from "@arcforge/session"
export type { AgentRunner, AgentTalk, HeldRuntime, Message, RunInput, Talking, Turn } from "./runner"
export { stageFor, unitFor, type BootStage, type BootProgress, type BuildUnit, type UnitTiming } from "./progress"
export { sessionHasEntries, sessionHead, sessionOpening, isListableSession, workplace, type SessionOpening, type SessionRecord, type SessionHead } from "./sessions"
export { ZENO, type ZenoT } from "./zeno"
export { Profile, type ProfileT } from "./profile"
// Sessions() acts on ONE log by path (fork, rename) as well as listing them,
// so it is reachable on its own rather than only through Runtime().
export { Sessions, type SessionsT } from "./sessions"
// An agent's uses held to their interfaces' conformance cases — what `axon conform` asks.
export { Conformance, type ConformanceT } from "./conformance"
