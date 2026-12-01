/**
 * Templates written in markdown: `<template lang="md">`.
 *
 * The body is markdown with Vue in it ({{ }}, v-if, v-for on `<template>`),
 * so a prompt reads as the page it renders to. A block shown on a condition
 * goes in a `<div v-if>`, whose tags are dropped from the output. It is compiled as an ordinary
 * Vue template with whitespace kept, and its output is taken as it stands:
 * no Turndown, which would flatten the markdown already written.
 *
 * Code is markdown's own: `<` inside a fence or an inline code span is text,
 * never a tag, so `git commit -- <paths>` is safe there. Outside code, `<`
 * starts an element as in any Vue template.
 */
export const md = {
    /** The source with an md template turned into one Vue compiles, or null when it has none. */
    prepare(source: string): string | null {
        const match = OPEN.exec(source)
        if (!match) return null
        const start = match.index + match[0].length
        const end = source.lastIndexOf("</template>")
        if (end < start) return null
        return `${source.slice(0, match.index)}<template>${keepGaps(escapeCode(source.slice(start, end)))}${source.slice(end)}`
    },

    /** Vue's SSR output as the markdown it was written as. */
    output(html: string): string {
        return decode(html.replace(/<!--[\s\S]*?-->|<\/?div>/g, ""))
            .replace(/[ \t]+\n/g, "\n")
            .replace(/\n{3,}/g, "\n\n")
            .trim()
    },
}

const OPEN = /<template\s+lang=["']md["']\s*>/

/** `<` in fences and code spans, as an entity Vue reads back as text. */
function escapeCode(body: string): string {
    return body.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$|`[^`\n]+`/gm, code => code.replace(/</g, "&lt;"))
}

/**
 * A gap of only whitespace between two tags or interpolations is one space to Vue, even with
 * whitespace kept, so the blank line between two `<div v-if>` blocks would vanish.
 * Written as an interpolation of itself, it stays exactly as typed; never
 * before a `v-else`, which must follow its `v-if` with nothing between.
 */
function keepGaps(body: string): string {
    return body.replace(/(>|\}\})(\s*\n\s*)(?=<(?![^>]*\bv-else)|\{\{)/g, (_, edge: string, gap: string) => `${edge}{{ ${JSON.stringify(gap)} }}`)
}

const ENTITIES: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&amp;": "&" }

function decode(text: string): string {
    return text.replace(/&(lt|gt|quot|#39|amp);/g, entity => ENTITIES[entity]!)
}
