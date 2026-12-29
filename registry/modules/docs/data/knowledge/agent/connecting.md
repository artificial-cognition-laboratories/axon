---
title: Connecting
description: "Three ways to reach a running Axon agent: the terminal, HTTP and WebSocket."
---

# Connecting

A running agent is a server. Whatever started it — `axon dev`, a container, a process on
another machine — it answers the same three ways: the terminal, HTTP and WebSocket.

## The terminal

Attach to its address from the terminal:

```
:attach http://localhost:3010
```

Sessions, thread history and the command palette work exactly as they do against a local
agent. See [Attaching](/docs/v2/agent/attaching).

## HTTP

Every route you defined in `server/api/` is served at the agent's address, beside the
built-in chat route:

```bash
# Chat — the built-in route, on every agent
curl -X POST http://localhost:3010/api/chat \
  -H "Content-Type: application/json" \
  -d '{ "message": "summarise my open issues" }'

# Any route you defined
curl -X POST http://localhost:3010/api/scout
```

Routes that call `axon.stream()` return a streaming response. Consume it as Server-Sent
Events or a chunked transfer.

## WebSocket

For a persistent connection and real-time streaming, connect to the thread WebSocket:

```bash
wscat -c ws://localhost:3010/thread
```

The thread protocol is the one the terminal uses. Send messages, and receive entries as they
are produced.

## Who may connect

An agent you run yourself asks for no credential: it is inside your own trust boundary, and
whoever can reach its port can talk to it. Put it on a public address and the network in
front of it is the gate — a reverse proxy, a private network, a firewall rule. The agent does
not decide that for you.
