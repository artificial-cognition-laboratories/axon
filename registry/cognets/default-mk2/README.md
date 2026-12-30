# @axon/default-mk2

The mind an Axon agent runs unless it names another.

It talks with a model: says what is new, streams the answer, runs the code the model asks for inside
the agent, and goes on until the model is done. You can speak while it works. With nothing said and
nothing under way, it does not run at all.

```ts
// axon.config.ts
export default defineAgent({
    cognet: "@axon/default-mk2",      // what you get with no `cognet` at all
    model: "codex:gpt-6-luna",        // any model from any provider you have
})
```

Any model can hold the conversation: a program that keeps its own, like Codex, or any model that
writes text, whose conversation Axon then keeps. You can change it between turns.

## Inside

| | |
|---|---|
| `src/sense` | hears messages and pictures, and what the model has just done |
| `src/control` | who the model is here, and what to say to it next |
| `src/motor` | says it, runs the code asked for, and writes to the chat |
| `src/world` | where the conversation and its work stand |

It needs one thing of the machine, a model that can converse (`converse@1`).
