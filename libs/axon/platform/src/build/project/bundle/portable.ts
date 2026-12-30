import { err } from "@arcforge/err"
import type { PackageJson } from "../manifest"

/** A range that names a place on this machine rather than a version. */
const HERE = /^(file|link|workspace|portal):/

/**
 * package.json as it leaves this machine.
 *
 * A checkout links the framework to its own working tree, which is a path that
 * exists here and nowhere else. The framework is not the artifact's to bring:
 * whoever installs it has their own, put there by their own prepare. So those
 * links are left out. A link to anything else is a dependency nobody could
 * install, and is refused.
 */
export function portable(pkg: PackageJson): PackageJson {
    const { overrides, ...rest } = pkg
    const kept = Object.fromEntries(Object.entries((overrides ?? {}) as Record<string, unknown>).filter(([, range]) => !local(range)))
    return {
        ...rest,
        ...(pkg.dependencies ? { dependencies: declared(pkg, pkg.dependencies) } : {}),
        ...(Object.keys(kept).length > 0 ? { overrides: kept } : {}),
    }
}

function declared(pkg: PackageJson, dependencies: Record<string, string>): Record<string, string> {
    return Object.fromEntries(Object.entries(dependencies).filter(([name, range]) => {
        if (!local(range)) return true
        if (name.startsWith("@arcforge/")) return false
        throw err("BUNDLE_INVALID", {
            detail: `${pkg.name} depends on "${name}" at ${range}, which is on this machine and nowhere else — publish it, and depend on the version`,
            context: { name: name, range: range },
        })
    }))
}

function local(range: unknown): boolean {
    return typeof range === "string" && HERE.test(range)
}
