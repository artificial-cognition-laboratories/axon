---
title: Escalations
description: "Escalation is the third answer between allow and deny — pause, ask the user when it happens, then continue."
---

# Escalations

Some calls should not be a yes or a no decided in advance. An agent searching the web is
usually fine; an agent searching the web on a machine you share is a decision you want to
make when it happens. **Escalation is the third answer** — pause, ask, continue.

::TerminalImage{src="/tui/policy-escalation-prompt.webp" alt="The terminal paused mid-tool-call, showing search.web with its query and three choices: allow once (just this call), allow always (remember this), and deny (refuse this call)"}
::

The agent is suspended mid-call. Nothing has run yet, and nothing will until you answer.

## Three outcomes

| | What happens |
|---|---|
| **allow once** | This call proceeds. The next identical call asks again. |
| **allow always** | This call proceeds, and a **grant** is written so it stops asking. |
| **deny** | The call is refused. The agent is told, and carries on. |

`Escape` denies. A policy prompt has no neutral exit — the call is blocked on your answer
and waits indefinitely until you allow or deny it.

Denial is not a crash. It reaches the agent as an ordinary error naming what was refused,
and a well-written agent adapts:

::TerminalImage{src="/tui/policy-denied.webp" alt="A denied tool call rendered as CAPSULE_POLICY_DENIED: search.web denied by policy, with the agent explaining it cannot access live web results and offering to help another way"}
::

## Where the rule comes from

Two files can ask for a prompt, and they answer different questions.

**`axon.config.ts`** — what *this agent* needs. The author knows their agent pushes to git
and wants a human on it:

```ts
// my-agent/axon.config.ts
export default defineAgent({
    policy: {
        shell: { allow: ["git"], args: { git: { escalate: ["push*"] } } },
    },
})
```

**`profile.config.ts`** — what *you* allow on this machine, across every agent, including
ones you installed and never read:

```ts
// profile.config.ts
export default defineProfile({
    policy: {
        tools:   { search: "escalate" },
        shell: { allow: ["*"], args: { "*": "escalate" }, spawn: false },
    },
})
```

The profile is a **ceiling**. An agent can narrow within it and can never widen past it, so
`search: "escalate"` above means every agent asks — whatever its own config says. The
stricter of the two layers wins on every call.

That is the division worth internalising: **the agent's config is a statement about the
agent, the profile's is a statement about your machine.** "This agent only reads `./src`"
belongs to the author. "Nothing on my laptop touches `~/.ssh`" belongs to you, because it
cannot depend on every agent author agreeing with you forever.

See [policy](/docs/v2/agent/policy) for the full field reference, and
[your policy](/docs/v2/tui/policy) for the ceiling a profile sets over every agent on your
machine.

## What "allow always" actually writes

A grant — recorded in your profile, not in either config file.

That placement is deliberate. Editing a config you authored from a palette keypress is
invasive, and an agent-level grant could not widen a profile that escalated anyway, so
"always" would fail confusingly in exactly the case that produced the prompt.

A grant is keyed to **the agent and the exact subject you were asked about**, never widened
into a pattern. Approving `git push origin main` does not silently become `git push *` —
if you want that, write it in your config, where it is a decision you made rather than one
inferred from a single yes.

**A grant can only ever satisfy an escalation.** It can never overturn a `deny` from either
layer. "Stop asking me this" and "override the rule I set" are different acts, and
collapsing them would let one keypress undo a machine-wide rule you set deliberately.

Grants live in `~/.axon/profiles/<you>/store/grants.jsonl`, and revocation appends rather
than rewrites — a decision made and later withdrawn is two facts, not zero. The file is the
audit trail.

## More than one at a time

Escalations **queue**. Two overlapping wakes can both raise one, and neither may be
dropped: a dropped escalation is a denial you never saw, on a call you might well have
allowed.

They are answered oldest first. Both the visible prompt and queued requests wait
indefinitely for your response; neither has a deadline.

## When nobody is watching

Headless — `axon <ref> -s <script>`, cron, CI, a route handler — there is no surface to ask. Escalations
**fail closed immediately** when no decision surface is attached.

They are recorded as **expired rather than denied**, which is a real distinction: nothing
refused the call, nobody was there. The record survives, so approving the request later
writes a grant that the next attempt reads.

The practical consequence: an agent you intend to run unattended should not depend on
escalation. Decide those rules in config, where they hold with nobody present.

## Seeing what happened

Every escalation is recorded — including ones you answered instantly — which is what makes
"three escalations this session, two approved" answerable after the fact.

In a conversation the decision shows inline: `capsule:escalating` while it waits,
`capsule:denied` if refused. `:open log` puts the full event stream in your editor, and
`:open flame` shows where the pause sat in the run. See
[events](/docs/v2/api/events).

## See also

**[policy](/docs/v2/agent/policy)** — the agent's own block, and every rule shape.

**[policy](/docs/v2/agent/policy)** — the rules, and the ceiling a profile sets above them.

**[Kernel & Policy](/docs/v2/concepts/kernel-and-policy)** — how enforcement works, and why
a denied call never reaches the function body.
