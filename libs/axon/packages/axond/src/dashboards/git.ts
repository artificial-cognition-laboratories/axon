/**
 * A repository's commits, read from git: when, by whom, and which files.
 *
 * Read on each query rather than kept, because git already keeps them, and
 * a second copy would be one more thing to fall out of step.
 */
export type Commit = { at: string; author: string; files: string[] }

/** Every commit since a moment, touching `scope` when one is given; newest first, as git gives them. */
export function commits(workspace: string, since: number, scope?: string): Commit[] {
    const args = ["git", "-C", workspace, "log", `--since=${new Date(since).toISOString()}`, "--format=\x1e%aI\x1f%an", "--name-only", "--no-renames"]
    if (scope) args.push("--", scope)
    const run = Bun.spawnSync(args, { windowsHide: true, stdout: "pipe", stderr: "pipe" })
    if (run.exitCode !== 0) throw new Error(`git log in ${workspace}: ${new TextDecoder().decode(run.stderr).trim() || `exit ${run.exitCode}`}`)
    return new TextDecoder().decode(run.stdout).split("\x1e").filter(chunk => chunk.trim() !== "").map(chunk => {
        const [head, ...rest] = chunk.split("\n")
        const [at, author] = head!.split("\x1f")
        return { at: at!, author: author ?? "unknown", files: rest.map(line => line.trim()).filter(Boolean) }
    })
}
