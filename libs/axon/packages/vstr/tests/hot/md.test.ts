import { test, expect, describe } from "bun:test"
import { vstr } from "../../src/index"

const source = [
    `<template lang="md">`,
    `## Head {{ name }}`,
    ``,
    `| a | b |`,
    `|---|---|`,
    `| 1 & 2 | "x" |`,
    ``,
    "```bash",
    "git commit -- <paths>",
    "```",
    ``,
    "Run `arc deploy <target>` tonight.",
    ``,
    `<div v-if="shown">`,
    `Shown: {{ items.join(", ") }}.`,
    `</div>`,
    `<div v-else>`,
    `Hidden.`,
    `</div>`,
    ``,
    `{{ items.map(item => \`- \${item}\`).join("\\n") }}`,
    `</template>`,
    ``,
    `<script setup lang="ts">`,
    `const name = "there"`,
    `const shown = true`,
    `const items = ["a", "b"]`,
    `</script>`,
].join("\n")

describe("vstr — markdown templates", () => {
    test("keep their markdown, interpolate, and take directives on <div>", async () => {
        const out = await vstr.source(source, { noCache: true }).render()
        expect(out).toBe([
            `## Head there`,
            ``,
            `| a | b |`,
            `|---|---|`,
            `| 1 & 2 | "x" |`,
            ``,
            "```bash",
            "git commit -- <paths>",
            "```",
            ``,
            "Run `arc deploy <target>` tonight.",
            ``,
            `Shown: a, b.`,
            ``,
            `- a`,
            `- b`,
        ].join("\n"))
    })
})
