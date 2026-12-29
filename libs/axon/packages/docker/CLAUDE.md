# @axon/docker — Self-Host Base Image

## What This Is

The base image and boot lifecycle for running an Axon agent in a container you
host. `axon bundle --image` writes a Dockerfile `FROM axon/base:<version>` that
copies the agent to `/agent`; this package is what that image runs.

It used to be the Axon Cloud deployment container, fed by a Cloud Run
provisioner that pulled source from GCS at boot. Deployments were removed
2026-12-08, and with them the GCS hydrate path: source is now always in the
image (or a mounted volume) before boot.

## The Design

**The invariant (non-negotiable): the runtime writes a native local filesystem
and is completely container-oblivious.** `Axon()` scans a folder and serves —
it never knows it is in a container. Every container concern lives in the
leaves around it, never inside the runtime.

```
boot.ts                  thin entrypoint: read env → Boot() → print readiness
Boot() (lifecycle.ts)    orchestrator
 ├─ Blueprint() → Axon() scan the folder (AX-BLUEPRINT-003 if it is empty), boot
 └─ Serve()              bind the port, own SIGTERM/crash lifecycle
```

**Readiness is structural.** `Serve` binds the port only AFTER `Axon()` has
fully booted, so the moment the port accepts connections the agent is genuinely
ready, and `/_axon/health` answers.

**Sessions are ephemeral.** Sessions are written to the container's local fs
and die with it unless the host mounts a volume there. Persisting memory across
boots is a userland concern — the platform makes no assumptions about what a
cognet's state means, so it cannot own restore.

## Key Interfaces

- `boot.ts` — container entrypoint. Env: `AGENT_ROOT` (default `/agent`),
  `PORT` (default 8080).
- `Boot({ agentRoot, port })` — the lifecycle orchestrator. Returns `{ port, stop }`.
- `Serve({ runtime, port })` — port binding + process lifecycle.
- `Dockerfile` — copies the whole `libs/` tree and installs the workspace graph
  (never hand-lists packages — that rot stranded the pre-rewrite Dockerfile).
- `deploy.ts` — builds and pushes the image, and refuses to when `VERSION`
  disagrees with `AXON_BASE_VERSION` in `libs/axon/types/src/image.ts`.

## The wire: /_axon/*

The agent server exposes a framework-reserved surface (`libs/axon/core/.../server/endpoints.ts`),
independent of user routes, that `AxonCloud.attach(url)` speaks to:
`GET /_axon/health`, `POST /_axon/request`, `POST /_axon/stream` (SSE).

## Known Debt

- **`/_axon/*` is UNAUTHENTICATED.** A container with public ingress is open to
  anyone with the URL. The host must gate it (a reverse proxy, a private
  network). The connect-token gate that existed for Cloud Run went with
  deployments.
- **The image is pushed where self-hosters cannot pull it.** `deploy.ts` pushes
  to the private `europe-west1-docker.pkg.dev/axon-487515/axon/axon-base`, while
  the bundler pins the public `axon/base` (`AXON_BASE_IMAGE`). Until the script
  publishes to `axon/base`, `axon bundle --image` builds FROM an image nobody
  outside can pull.
- **Case-collision footgun:** the orchestrator is `lifecycle.ts`, not `Boot.ts`,
  because `boot.ts` importing `./Boot` silently resolved to the wrong module in
  Bun (module dies with no output). Do not reintroduce a `Boot.ts` beside `boot.ts`.
