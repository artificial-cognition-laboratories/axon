// @arcforge/kernel — ring 0.
//
// Owns the machine's resources and the execution of everything an agent asks
// for. The ONLY constructor of the unprivileged capsule, and the one place
// policy is enforced. Knows nothing about cognition: it hands the cognet a
// syscall table (KernelAbi, in @arcforge/types) and never learns what the
// model sees or how the brain thinks.
//
// Its collaborators — the event bus and the loaded cognet — arrive through
// opts as structural contracts (./contracts), never as imports from the
// composition root that builds them. That is what keeps ring 0 free of any
// dependency on the layer above it.
export { Kernel, type AxonKernelT } from "./kernel"
export type { KernelBus, KernelCognet } from "./contracts"
// The policy gate, for the supervisor's side: a model that works outside the
// agent's box is judged by the same rules, asked about the same way, and
// recorded with the same events as the agent's own tools.
export { faulted } from "./faulted"
export { Mediation, type MediationT } from "./mediation"

// The capsule's executable surface — the kernel reports executable reality,
// callers decide how it enters model context. How that surface is SPELLED
// (for a model, for tsc, as an output contract) belongs to @arcforge/air:
// the kernel owns what is callable, never how it is written down.
export { toScope, toScopeModule, isLoadable } from "./scope"
