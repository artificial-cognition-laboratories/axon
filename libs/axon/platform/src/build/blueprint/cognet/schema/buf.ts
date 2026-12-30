import { join, dirname } from "node:path"
import { err } from "@arcforge/err"

/** `buf`'s own names for the machines it is built for, where they are not `<platform>-<arch>`. */
const NAMED: Readonly<Record<string, string>> = { "linux-arm64": "linux-aarch64", "linux-arm": "linux-armv7" }

/**
 * The `buf` program installed beside the platform, or beside the CLI that has
 * the platform bundled into it: both declare it.
 *
 * The program itself, not the package's `bin/buf`, which is a Node script
 * that finds the program and starts it: a machine with Bun may have no Node.
 * It is looked for from the package, whose dependency it is.
 */
export function buf(platform: string = process.platform, arch: string = process.arch): string {
    const machine = `${platform}-${arch}`
    const program = join(`@bufbuild/buf-${NAMED[machine] ?? machine}`, "bin", platform === "win32" ? "buf.exe" : "buf").replaceAll("\\", "/")
    try {
        return Bun.resolveSync(program, dirname(Bun.resolveSync("@bufbuild/buf/package.json", import.meta.dir)))
    } catch (cause) {
        throw err("COGNET_SCHEMA_COMPILER_MISSING", { detail: `${program} is not installed`, context: { platform: platform, arch: arch }, cause: cause })
    }
}
