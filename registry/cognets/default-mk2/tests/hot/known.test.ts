import { expect, test } from "bun:test"
import { known } from "../../src/control/known"

test("what there is to read is told by folder, under the one all of it is in", () => {
    expect(known([{ path: "/a/docs/cli/run.md" }, { path: "/a/own.md" }, { path: "/a/docs/cli/init.md" }])).toBe("/a/\ndocs/cli/: init.md, run.md\n./: own.md")
    expect(known([{ path: "/a/docs/one.md" }, { path: "/a/docsets/two.md" }])).toBe("/a/\ndocs/: one.md\ndocsets/: two.md")
    expect(known([])).toBe("")
})
