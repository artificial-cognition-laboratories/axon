#!/usr/bin/env bun
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Locus, type LocusHandle } from "../src"
import { distance, type Coord } from "../src/pure"
import { Columns, Planner, Ranker, type ColumnsHandle } from "../src/store"
import { Corpus, type CorpusHandle } from "./corpus"
import { Timer, type Timing } from "./timer"

/**
 * The engine bench — what each geometry operation costs, with no model anywhere.
 *
 * Recall in research/locus is cast → gather → Jev rerank, and the rerank's second
 * of network time hides everything under it. This times the engine alone, at
 * every layer a caller can enter: the bulk ranker over raw columns, the planner's
 * narrowing, `near()` end to end with hydration, and the operations around them
 * (reference metric, regions, consolidation, stats, durable load and boot).
 *
 * Every number is per operation at p50 unless the unit says otherwise. `ns/cell`
 * is the ranker's throughput: nanoseconds per (candidate × axis the probe
 * measured), the figure a change to the inner loop moves.
 *
 *   bun run bench                                  the default grid
 *   bun run bench --records 1000,100000 --axes 79   a chosen grid
 *   bun run bench --sqlite                         add durable load and boot
 */

const args = parseArgs(process.argv.slice(2))
const timer = Timer({ warmup: 3, minRuns: 5, minMs: 300, maxRuns: 2_000 })

/** The cast of a real ask measures about eight of seventy-nine axes (memory journal, 2026-12-09). */
const AIM_AXES = 8
const WIDTH = 10
const REGIONS = 64
/** Leader clustering is quadratic when little clusters: 5k slots was 12s, so the bench holds it to what it can repeat. */
const CONSOLIDATE_SLOTS = 2_000

type Cell = { records: number; axes: number }
type Row = { op: string; records: number; axes: number; timing: Timing; note: string }
type Fixture = {
    corpus: CorpusHandle
    columns: ColumnsHandle
    planner: ReturnType<typeof Planner>
    ranker: ReturnType<typeof Ranker>
    locus: LocusHandle
    live: number[]
    aim: Coord
    full: Coord
    ids: string[]
    pairs: [Coord, Coord][]
    cell: Cell
}

/**
 * The operations, as data. Each takes a built fixture and returns what to time
 * plus a note that turns the timing into a rate. One table, so adding an op is a
 * row rather than another block in the loop.
 */
const OPS: { op: string; run: (f: Fixture) => () => unknown; note: (f: Fixture, t: Timing) => string }[] = [
    {
        op: "rank: aim (8 axes)",
        run: f => () => f.ranker.rank(f.aim, f.live),
        note: (f, t) => `${nsPerCell(t, f.cell.records, AIM_AXES)} ns/cell`,
    },
    {
        op: "rank: full probe",
        run: f => () => f.ranker.rank(f.full, f.live),
        note: (f, t) => `${nsPerCell(t, f.cell.records, f.cell.axes)} ns/cell`,
    },
    {
        op: "rank: full, one domain",
        run: f => () => f.ranker.rank(f.full, f.live, { domain: "d0" }),
        note: (f, t) => `${nsPerCell(t, f.cell.records, Math.min(WIDTH, f.cell.axes))} ns/cell`,
    },
    {
        op: "narrow: live only",
        run: f => () => f.planner.select({}),
        note: (f, t) => `${nsPerRow(t, f.cell.records)} ns/row`,
    },
    {
        op: "narrow: 1 predicate",
        run: f => () => f.planner.select({ where: { a0: { gt: 0.5 } } }),
        note: (f, t) => `${nsPerRow(t, f.cell.records)} ns/row`,
    },
    {
        op: "narrow: 3 predicates",
        run: f => () => f.planner.select({ where: { a0: { gt: 0.3 }, a1: { lt: 0.7 }, a2: { measured: true } } }),
        note: (f, t) => `${nsPerRow(t, f.cell.records)} ns/row`,
    },
    {
        op: "narrow: time window 10%",
        run: f => () => f.planner.select({ when: { from: 0, to: Math.floor(f.cell.records / 10) } }),
        note: (f, t) => `${nsPerRow(t, f.cell.records)} ns/row`,
    },
    {
        op: "narrow: 1k ids",
        run: f => () => f.planner.select({ ids: f.ids }),
        note: (f, t) => `${nsPerRow(t, f.cell.records)} ns/row`,
    },
    {
        op: "near: aim, limit 10",
        run: f => () => f.locus.records.near(f.aim, { limit: 10 }),
        note: (f, t) => `${share(t, f, "rank: aim (8 axes)")} in rank`,
    },
    {
        op: "near: aim, limit 250",
        run: f => () => f.locus.records.near(f.aim, { limit: 250 }),
        note: () => "the pool recall hands to rerank",
    },
    {
        op: "near: aim, 1k ids",
        run: f => () => f.locus.records.near(f.aim, { ids: f.ids, limit: 250 }),
        note: () => "the text channel's shape",
    },
    {
        op: "distance: reference, full",
        run: f => () => {
            for (const [a, b] of f.pairs) distance(f.corpus.space, a, b)
        },
        note: (f, t) => `${Math.round((t.p50 * 1e6) / f.pairs.length)} ns/pair`,
    },
    {
        op: `claims: ${REGIONS} regions`,
        run: f => () => f.locus.regions.claims(f.full),
        note: (f, t) => `${Math.round((t.p50 * 1e6) / (REGIONS * 2))} ns/prototype`,
    },
    {
        op: `consolidate: plan ${CONSOLIDATE_SLOTS}`,
        run: f => () => f.locus.records.planConsolidation({ radius: 0.15, slots: f.live.slice(0, CONSOLIDATE_SLOTS) }),
        note: f => {
            const report = f.locus.records.planConsolidation({ radius: 0.15, slots: f.live.slice(0, CONSOLIDATE_SLOTS) })
            return `${report.leaders} leaders, ${short(report.comparisons)} comparisons`
        },
    },
    {
        op: "stats: axes",
        run: f => () => f.locus.stats.axes(),
        note: (f, t) => `${nsPerCell(t, f.cell.records, f.cell.axes)} ns/cell`,
    },
]

const rows: Row[] = []

for (const axes of args.axes) {
    for (const records of args.records) {
        const cell = { records: records, axes: axes }
        const built = await build(cell)
        rows.push({ op: "load: columns.put", records: records, axes: axes, timing: built.load, note: `${perSecond(built.load, records)} rows/s` })
        rows.push({ op: "load: putMany (memory)", records: records, axes: axes, timing: built.putMany, note: `${perSecond(built.putMany, records)} rows/s` })

        for (const one of OPS) {
            const timing = await timer.time(one.run(built.fixture))
            rows.push({ op: one.op, records: records, axes: axes, timing: timing, note: one.note(built.fixture, timing) })
            process.stderr.write(".")
        }
        await built.fixture.locus.close()

        if (args.sqlite && records <= 100_000) rows.push(...(await durable(cell)))
        process.stderr.write(` ${records}×${axes}\n`)
    }
}

print(rows)

/** Build every structure an op reads: raw columns and their planner/ranker, plus a whole Locus for end-to-end calls. */
async function build(cell: Cell) {
    const corpus = Corpus({ seed: 1, axes: cell.axes, width: WIDTH, records: cell.records, coverage: 1 })
    const columns = Columns({ space: corpus.space })
    const locus = await Locus({ space: corpus.space, conn: { type: "memory" } })

    let loadMs = 0
    let putManyMs = 0
    for (const batch of corpus.batches(10_000)) {
        const rows = batch.map(input => ({ id: input.id!, at: input.at!, values: input.coord.values, conf: input.coord.conf }))
        let started = Bun.nanoseconds()
        for (const row of rows) columns.put(row)
        loadMs += (Bun.nanoseconds() - started) / 1e6
        started = Bun.nanoseconds()
        await locus.records.putMany(batch)
        putManyMs += (Bun.nanoseconds() - started) / 1e6
    }

    for (let i = 0; i < REGIONS; i++) {
        await locus.regions.open(`k${i}`, corpus.point(1))
        await locus.regions.absorb(`k${i}`, corpus.point(1))
    }

    const live = [...columns.slotsLive()]
    const step = Math.max(1, Math.floor(cell.records / 1_000))
    const ids = Array.from({ length: Math.min(1_000, cell.records) }, (_, i) => `r${i * step}`)
    const pairs = Array.from({ length: 1_000 }, () => [corpus.point(1), corpus.point(1)] as [Coord, Coord])

    const fixture: Fixture = {
        corpus: corpus,
        columns: columns,
        planner: Planner({ space: corpus.space, columns: columns }),
        ranker: Ranker({ space: corpus.space, columns: columns }),
        locus: locus,
        live: live,
        aim: corpus.probe(AIM_AXES),
        full: corpus.probe(cell.axes),
        ids: ids,
        pairs: pairs,
        cell: cell,
    }
    const once = (ms: number): Timing => ({ runs: 1, p50: ms, p95: ms, min: ms })
    return { fixture: fixture, load: once(loadMs), putMany: once(putManyMs) }
}

/** SQLite: a durable load, then the boot that rebuilds the columns from it. Each once — the file is the state. */
async function durable(cell: Cell): Promise<Row[]> {
    const dir = mkdtempSync(join(tmpdir(), "locus-bench-"))
    const path = join(dir, "bench.db")
    const corpus = Corpus({ seed: 1, axes: cell.axes, width: WIDTH, records: cell.records, coverage: 1 })

    try {
        const writer = await Locus({ space: corpus.space, conn: { type: "sqlite", path: path } })
        let started = Bun.nanoseconds()
        for (const batch of corpus.batches(10_000)) await writer.records.putMany(batch)
        const write = (Bun.nanoseconds() - started) / 1e6
        await writer.close()

        started = Bun.nanoseconds()
        const reader = await Locus({ space: corpus.space, conn: { type: "sqlite", path: path } })
        const boot = (Bun.nanoseconds() - started) / 1e6
        const probe = corpus.probe(AIM_AXES)
        const near = await timer.time(() => reader.records.near(probe, { limit: 10 }))
        await reader.close()

        const once = (ms: number): Timing => ({ runs: 1, p50: ms, p95: ms, min: ms })
        return [
            { op: "sqlite: putMany", records: cell.records, axes: cell.axes, timing: once(write), note: `${perSecond(once(write), cell.records)} rows/s` },
            { op: "sqlite: boot", records: cell.records, axes: cell.axes, timing: once(boot), note: `${perSecond(once(boot), cell.records)} rows/s` },
            { op: "sqlite: near aim, limit 10", records: cell.records, axes: cell.axes, timing: near, note: "hydrates from disk" },
        ]
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}

function print(all: readonly Row[]): void {
    console.log(`\n# locus engine bench — ${new Date().toISOString().slice(0, 10)}, ${navigator.hardwareConcurrency} threads, bun ${Bun.version}\n`)
    for (const axes of args.axes) {
        console.log(`\n## ${axes} axes (${Math.ceil(axes / WIDTH)} domains)\n`)
        const header = ["op", ...args.records.map(count => `${short(count)} p50`), `${short(args.records.at(-1)!)} p95`, "rate @ largest"]
        console.log(`| ${header.join(" | ")} |`)
        console.log(`|${header.map(() => "---").join("|")}|`)
        const names = [...new Set(all.filter(row => row.axes === axes).map(row => row.op))]
        for (const name of names) {
            const cells = args.records.map(records => all.find(row => row.op === name && row.axes === axes && row.records === records))
            const last = cells.findLast(cell => cell !== undefined)
            console.log(`| ${[name, ...cells.map(cell => (cell ? ms(cell.timing.p50) : "–")), last ? ms(last.timing.p95) : "–", last?.note ?? ""].join(" | ")} |`)
        }
    }
}

function share(t: Timing, f: Fixture, op: string): string {
    const rank = rows.find(row => row.op === op && row.records === f.cell.records && row.axes === f.cell.axes)
    return rank ? `${Math.round((rank.timing.p50 / t.p50) * 100)}%` : "?"
}

function nsPerCell(t: Timing, records: number, axes: number): string {
    return ((t.p50 * 1e6) / (records * axes)).toFixed(2)
}

function nsPerRow(t: Timing, records: number): string {
    return ((t.p50 * 1e6) / records).toFixed(1)
}

function perSecond(t: Timing, count: number): string {
    return short(Math.round(count / (t.p50 / 1000)))
}

function ms(value: number): string {
    if (value < 0.1) return `${Math.round(value * 1000)}µs`
    if (value < 10) return `${value.toFixed(2)}ms`
    return `${Math.round(value)}ms`
}

function short(n: number): string {
    if (n >= 1e6) return `${+(n / 1e6).toFixed(1)}M`
    if (n >= 1e3) return `${+(n / 1e3).toFixed(1)}k`
    return `${n}`
}

function parseArgs(argv: string[]): { records: number[]; axes: number[]; sqlite: boolean } {
    const list = (flag: string, fallback: number[]) => {
        const at = argv.indexOf(flag)
        if (at === -1) return fallback
        const value = argv[at + 1]
        if (!value) throw new Error(`${flag} needs a comma-separated list`)
        return value.split(",").map(part => {
            const n = Number(part)
            if (!Number.isInteger(n) || n <= 0) throw new Error(`${flag}: "${part}" is not a positive integer`)
            return n
        })
    }
    return {
        records: list("--records", [1_000, 10_000, 100_000, 1_000_000]),
        axes: list("--axes", [24, 79, 160]),
        sqlite: argv.includes("--sqlite"),
    }
}
