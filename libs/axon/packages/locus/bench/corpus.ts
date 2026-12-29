import { Space, type Axis, type Coord, type SpaceHandle } from "../src/pure"
import type { RecordInput } from "../src/types"
import { Rng } from "../tests/rng"

export type CorpusOpts = {
    seed: number
    axes: number
    /** Axes per domain. Domains are what the metric normalises within. */
    width: number
    records: number
    /** Fraction of axes each record measured. 1 is a producer that answers everything, as the Locus tagger does. */
    coverage: number
}

/**
 * Corpus — a seeded store's worth of positions, and probes to ask it with.
 *
 * For timing, not for recall: values are clustered only so a ranking has a
 * realistic spread of distances to sort, not to plant a truth. What the engine's
 * cost depends on is the shape (rows, axes, how many of them a probe measured)
 * and that is what the opts name.
 */
export function Corpus(opts: CorpusOpts) {
    const rng = Rng(opts.seed)
    const space = buildSpace(opts.axes, opts.width)
    const centres = Array.from({ length: 32 }, () => Float32Array.from({ length: opts.axes }, () => rng.next()))

    return {
        space: space,

        /** Every record, in batches, so a million never sits in memory twice. */
        *batches(size: number): Generator<RecordInput[]> {
            for (let start = 0; start < opts.records; start += size) {
                const count = Math.min(size, opts.records - start)
                yield Array.from({ length: count }, (_, i) => ({ id: `r${start + i}`, at: start + i, coord: point(opts.coverage) }))
            }
        },

        /** A probe measured on `measured` axes — the cast of an ask measures eight or so of seventy-nine. */
        probe(measured: number): Coord {
            const values = new Float32Array(opts.axes)
            const conf = new Float32Array(opts.axes)
            const chosen = rng.shuffle(Array.from({ length: opts.axes }, (_, i) => i)).slice(0, measured)
            for (const axis of chosen) {
                values[axis] = rng.next()
                conf[axis] = 1
            }
            return Object.freeze({ space: space.version, values: values, conf: conf })
        },

        /** A random record-shaped position, for the operations that take one (claims, reference distance). */
        point: (coverage: number) => point(coverage),
    }

    function point(coverage: number): Coord {
        const centre = centres[rng.int(centres.length)]!
        const values = new Float32Array(opts.axes)
        const conf = new Float32Array(opts.axes)
        for (let axis = 0; axis < opts.axes; axis++) {
            if (coverage < 1 && rng.next() >= coverage) continue
            values[axis] = Math.min(1, Math.max(0, centre[axis]! + rng.normal() * 0.15))
            conf[axis] = 1
        }
        return Object.freeze({ space: space.version, values: values, conf: conf })
    }
}

export type CorpusHandle = ReturnType<typeof Corpus>

function buildSpace(count: number, width: number): SpaceHandle {
    const axes: Axis[] = Array.from({ length: count }, (_, i) => ({
        name: `a${i}`,
        domain: `d${Math.floor(i / width)}`,
        kind: "noul",
        question: `axis ${i}`,
    }))
    return Space({ axes: axes })
}
