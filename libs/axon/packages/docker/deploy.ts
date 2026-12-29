#!/usr/bin/env bun
/**
 * axon-base image build + push script.
 *
 * Usage:
 *   bun run libs/axon/packages/docker/deploy.ts               # build + push current version
 *   bun run libs/axon/packages/docker/deploy.ts --bump patch   # bump patch, build, push
 *   bun run libs/axon/packages/docker/deploy.ts --bump minor   # bump minor, build, push
 *   bun run libs/axon/packages/docker/deploy.ts --bump major   # bump major, build, push
 *   bun run libs/axon/packages/docker/deploy.ts --local        # build local tag only, no push
 *
 * Must be run from the repo root (build context is the monorepo root).
 */

import { join } from "node:path"
import { readFileSync, writeFileSync } from "node:fs"

const REGISTRY = "europe-west1-docker.pkg.dev/axon-487515/axon"
const IMAGE_NAME = "axon-base"
const DOCKER_DIR = "libs/axon/packages/docker"
const VERSION_FILE = join(DOCKER_DIR, "VERSION")
const DOCKERFILE = join(DOCKER_DIR, "Dockerfile")

// ── Args ─────────────────────────────────────────────────────────────────────

const args = process.argv.slice(2)
// indexOf returns -1 when --bump is absent, so `args[-1 + 1]` read args[0] as the
// bump value — any flag-only invocation (`--local`, `--dry-run`) then died with
// "invalid --bump value: --local". Only read the next arg when the flag is there.
const bumpIndex = args.indexOf("--bump")
const bumpArg = bumpIndex === -1
    ? undefined
    : (args[bumpIndex + 1] as "patch" | "minor" | "major" | undefined)
const isLocal = args.includes("--local")
const dryRun = args.includes("--dry-run")

if (bumpIndex !== -1 && bumpArg === undefined) {
    console.error("[deploy] --bump needs a value. Use patch | minor | major")
    process.exit(1)
}

// ── Version ──────────────────────────────────────────────────────────────────

function readVersion(): string {
    return readFileSync(VERSION_FILE, "utf-8").trim()
}

function bumpVersion(version: string, part: "patch" | "minor" | "major"): string {
    const [maj, min, pat] = version.split(".").map(Number)
    switch (part) {
        case "major":
            return `${maj + 1}.0.0`
        case "minor":
            return `${maj}.${min + 1}.0`
        case "patch":
            return `${maj}.${min}.${pat + 1}`
    }
}

let version = readVersion()

if (bumpArg) {
    if (!["patch", "minor", "major"].includes(bumpArg)) {
        console.error(`[deploy] invalid --bump value: ${bumpArg}. Use patch | minor | major`)
        process.exit(1)
    }
    const next = bumpVersion(version, bumpArg)
    console.log(`[deploy] bumping version ${version} → ${next}`)
    if (!dryRun) writeFileSync(VERSION_FILE, next + "\n")
    version = next
}

console.log(`[deploy] axon-base v${version}`)

// ── Version consistency ───────────────────────────────────────────────────────
//
// Two files name this version:
//
//   libs/axon/packages/docker/VERSION   what this script tags
//   libs/axon/types/src/image.ts        what the BUNDLER writes into a
//                                       self-host Dockerfile
//
// Checked rather than synced: a rewrite-by-regex is a sync that fails silently
// when its pattern stops matching, and a self-host Dockerfile then pins a base
// this script never built. Failing here is loud, and the fix is one edit.
if (!isLocal) {
    const file = "libs/axon/types/src/image.ts"
    const found = /AXON_BASE_VERSION = ["']([^"']+)["']/.exec(readFileSync(file, "utf-8"))?.[1]
    if (found !== version) {
        console.error(
            `[deploy] AXON_BASE_VERSION is ${version} here but ${file} says ${found ?? "nothing"}\n` +
            `[deploy] update it and re-run — a self-host Dockerfile must pin the runtime this builds.`,
        )
        if (!dryRun) process.exit(1)
    }
}

// ── Tags ─────────────────────────────────────────────────────────────────────

const versionedTag = isLocal ? `${IMAGE_NAME}:${version}` : `${REGISTRY}/${IMAGE_NAME}:${version}`

const latestTag = isLocal ? `${IMAGE_NAME}:latest` : `${REGISTRY}/${IMAGE_NAME}:latest`

// ── Build ────────────────────────────────────────────────────────────────────

const buildCmd = [
    "docker",
    "build",
    "-f",
    DOCKERFILE,
    "-t",
    versionedTag,
    "-t",
    latestTag,
    ".", // build context = monorepo root
]

console.log(`[deploy] building image...`)
console.log(`         ${buildCmd.join(" ")}`)

if (!dryRun) {
    const build = Bun.spawnSync(buildCmd, { windowsHide: true, stdio: ["inherit", "inherit", "inherit"] })
    if (build.exitCode !== 0) {
        console.error(`[deploy] docker build failed (exit ${build.exitCode})`)
        process.exit(build.exitCode ?? 1)
    }
}

// ── Push ─────────────────────────────────────────────────────────────────────

if (!isLocal) {
    for (const tag of [versionedTag, latestTag]) {
        console.log(`[deploy] pushing ${tag}`)
        if (!dryRun) {
            const push = Bun.spawnSync(["docker", "push", tag], { windowsHide: true,
                stdio: ["inherit", "inherit", "inherit"],
            })
            if (push.exitCode !== 0) {
                console.error(`[deploy] docker push failed for ${tag} (exit ${push.exitCode})`)
                process.exit(push.exitCode ?? 1)
            }
        }
    }
    console.log(`[deploy] pushed ${REGISTRY}/${IMAGE_NAME}:${version}`)
    console.log(`[deploy] pushed ${REGISTRY}/${IMAGE_NAME}:latest`)
} else {
    console.log(`[deploy] local build complete — skipping push (--local)`)
}

console.log(`[deploy] done. axon-base v${version}`)
