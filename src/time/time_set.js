import { Temporal } from './temporal_utils.js';

const compare = Temporal.Instant.compare;
const earlier = (a, b) => (compare(a, b) <= 0 ? a : b);
const later = (a, b) => (compare(a, b) >= 0 ? a : b);

function unionOfIntervals(intervals) {
    const sorted = intervals.toSorted((a, b) => compare(a.start, b.start));
    const merged = [];
    for (const { start, end } of sorted) {
        const last = merged.at(-1);
        if (last && compare(start, last.end) <= 0)
            last.end = later(last.end, end);
        else merged.push({ start, end });
    }
    return merged;
}

function clipIntervals(intervals, from, to) {
    const clipped = [];
    for (const { start, end } of intervals) {
        const s = later(start, from);
        const e = earlier(end, to);
        if (compare(s, e) < 0) clipped.push({ start: s, end: e });
    }
    return clipped;
}

// Both lists are normalized.
function intersectionOfIntervals(a, b) {
    const out = [];
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
        const start = later(a[i].start, b[j].start);
        const end = earlier(a[i].end, b[j].end);
        if (compare(start, end) < 0) out.push({ start, end });
        if (compare(a[i].end, b[j].end) < 0) i++;
        else j++;
    }
    return out;
}

// Both lists are normalized.
function differenceOfIntervals(a, b) {
    const out = [];
    let j = 0;
    for (const { start, end } of a) {
        let cursor = start;
        while (j < b.length && compare(b[j].end, cursor) <= 0) j++;
        for (let k = j; k < b.length && compare(b[k].start, end) < 0; k++) {
            if (compare(cursor, b[k].start) < 0)
                out.push({ start: cursor, end: b[k].start });
            cursor = later(cursor, b[k].end);
        }
        if (compare(cursor, end) < 0) out.push({ start: cursor, end });
    }
    return out;
}

const operands = (set, from, to) =>
    set.args.map((arg) => arg.intervals(from, to));

// Evaluators return normalized Intervals within [from, to).
const EVALUATORS = {
    always: (_set, from, to) => [{ start: from, end: to }],
    never: () => [],
    intervals: (set, from, to) => clipIntervals(set.args, from, to),
    union: (set, from, to) => unionOfIntervals(operands(set, from, to).flat()),
    intersection: (set, from, to) =>
        operands(set, from, to).reduce(intersectionOfIntervals),
    difference: (set, from, to) =>
        operands(set, from, to).reduce(differenceOfIntervals),
};

export class TimeSet {
    #op;
    #args;

    constructor(op, args = []) {
        this.#op = op;
        this.#args = Object.freeze(args);
        Object.freeze(this);
    }

    get op() {
        return this.#op;
    }

    get args() {
        return this.#args;
    }

    static always = new TimeSet('always');
    static never = new TimeSet('never');

    /** @param {Array<{start, end} | [start, end]>} intervals Instants; throws RangeError if start >= end. */
    static of(intervals) {
        const list = intervals.map((item) => {
            const { start, end } = Array.isArray(item)
                ? { start: item[0], end: item[1] }
                : item;
            if (compare(start, end) >= 0) {
                throw new RangeError(
                    `Interval start ${start} must be before end ${end}`,
                );
            }
            return { start, end };
        });
        return new TimeSet('intervals', unionOfIntervals(list));
    }

    union(...others) {
        return new TimeSet('union', [this, ...others]);
    }

    intersection(...others) {
        return new TimeSet('intersection', [this, ...others]);
    }

    difference(other) {
        return new TimeSet('difference', [this, other]);
    }

    contains(instant) {
        return (
            this.intervals(instant, instant.add({ nanoseconds: 1 })).length > 0
        );
    }

    /** Sorted, merged Intervals clipped to [from, to). */
    intervals(from, to) {
        if (compare(from, to) >= 0) return [];
        return EVALUATORS[this.#op](this, from, to);
    }
}
