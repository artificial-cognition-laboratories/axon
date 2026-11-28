import { resolve } from "node:path"
import { err } from "@arcforge/err"
import type { EventsT } from "../events/index"
import { series } from "../vitals/series"
import type { VitalsT } from "../vitals/index"
import { areasOf, type ControlLine } from "../controls/overview"
import { dashboard } from "./dashboard"
import type { Dashboard } from "./shape"
import { commits } from "./git"
import { query, type Result } from "./query"

type DashboardsOpts = {
    vitals: VitalsT
    events: EventsT
    /** The workspace's controls as the repo view lists them, and every run they've made. */
    controls: {
        lines(workspace: string): ControlLine[]
        runs(workspace: string): { at: string; control: string; status: string }[]
    }
}

/**
 * Dashboards: a workspace's chart pages, and the queries their panels ask.
 *
 * The files are the dashboards; this reads, checks and writes them, and
 * answers queries from what the workspace keeps, so the page never reads a
 * file and an agent can ask the same questions a chart does.
 */
export function Dashboards(opts: DashboardsOpts) {
    function invalid(reason: string, name: string): never {
        throw err("DASHBOARD_INVALID", { detail: reason, context: { dashboard: name } })
    }

    return {
        /**
         * The dashboards a workspace has, in its entry file's tab order. A
         * repository with none is given its first ones and the entry file
         * that opens them; one made since is added to the end of the tabs.
         */
        list(workspace: string): string[] {
            const root = resolve(workspace)
            if (!dashboard.names(root).length) {
                const starters = dashboard.starters()
                for (const each of starters) dashboard.write(root, each.name, each.dashboard)
                // In the order they're meant to be read: the overview first.
                dashboard.writeEntry(root, starters.map(each => each.name))
            }
            const names = dashboard.names(root)
            const order = dashboard.entry(root) ?? []
            const tabs = [...order.filter(name => names.includes(name)), ...names.filter(name => !order.includes(name))]
            if (JSON.stringify(tabs) !== JSON.stringify(order)) dashboard.writeEntry(root, tabs)
            return tabs
        },

        open(input: { workspace: string; name: string }): Dashboard {
            const read = dashboard.read(resolve(input.workspace), input.name)
            if (read === null) throw err("DASHBOARD_INVALID", { detail: `no dashboard ${input.name} in .agents/dashboards`, context: { dashboard: input.name } })
            if (!read.ok) invalid(read.reason, input.name)
            return read.value
        },

        /** The page's edits, checked as a file is, then written to the file. */
        save(input: { workspace: string; name: string; dashboard: unknown }): Dashboard {
            if (!/^[a-z0-9][a-z0-9-]*$/.test(input.name)) invalid(`"${input.name}" isn't a dashboard name: lowercase letters, digits and -`, input.name)
            const checked = dashboard.check(input.dashboard)
            if (!checked.ok) invalid(checked.reason, input.name)
            dashboard.write(resolve(input.workspace), input.name, checked.value)
            return checked.value
        },

        /** Answer one panel's question. */
        query(input: { workspace: string; query: unknown }): Result {
            const root = resolve(input.workspace)
            const checked = query.check(input.query)
            if (!checked.ok) invalid(checked.reason, "query")
            return query.run(checked.value, {
                vitals: name => series.read(root, name),
                events: kind => opts.events.read(root, kind),
                runs: opts.controls.runs(root),
                controls: opts.controls.lines(root).map(line => ({ name: line.name, status: line.status, said: line.said, next: line.next, at: line.at })),
                areas: areasOf(root),
                commits: (since, scope) => commits(root, since, scope),
            }, Date.now())
        },

        /** Something happened: `axon event deploy v0.1.20`. */
        event(input: { workspace: string; kind: string; label: string; by: string }): void {
            const checked = opts.events.check(input.kind, input.label)
            if (!checked.ok) throw err("DASHBOARD_INVALID", { detail: checked.reason, context: { event: input.kind } })
            opts.events.record(resolve(input.workspace), { at: new Date().toISOString(), kind: checked.value.kind, label: checked.value.label, by: input.by })
        },

        kinds(workspace: string): string[] {
            return opts.events.kinds(resolve(workspace))
        },
    }
}

export type DashboardsT = ReturnType<typeof Dashboards>
