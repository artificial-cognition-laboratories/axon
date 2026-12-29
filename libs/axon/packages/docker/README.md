# axon/base

The base image for self-hosting an Axon agent in a container.

## Using it

From an agent's directory, `axon bundle --image` writes a Dockerfile and builds it:

```dockerfile
FROM axon/base:<version>
COPY . /agent
```

Or run the base image directly over the agent's folder:

```sh
docker run -p 8080:8080 -v "$PWD:/agent" axon/base:<version>
```

The agent is served on `PORT`, with the framework surface at `/_axon/*` beside
your own `server/api/` routes. **It has no built-in auth** — put it behind your own
gate before exposing it.

## Environment variables

| Variable     | Default  | Description                                       |
| ------------ | -------- | ------------------------------------------------- |
| `AGENT_ROOT` | `/agent` | Path to the agent directory inside the container. |
| `PORT`       | `8080`   | HTTP port the runtime listens on.                 |

If `AGENT_ROOT` holds no `axon.config.ts`, the container exits at boot with
`AX-BLUEPRINT-003`.

## Versioning

The image version lives in `VERSION`, and must match `AXON_BASE_VERSION` in
`libs/axon/types/src/image.ts` — `deploy.ts` refuses to push when they differ.
Pin `FROM` to an explicit version, never `latest`.
