import {
    Temporal,
    addNanoseconds,
    durationNanoseconds,
    exactDuration,
    isValidTimeZone,
    localDate,
    nanosecondsBetween,
    nanosecondsToDuration,
    wallClockInstant,
} from './temporal_utils.js';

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

const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const WALL_CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const minutesOfDay = (hhmm) => {
    const [hour, minute] = hhmm.split(':').map(Number);
    return hour * 60 + minute;
};

const isWallClock = (value, allow24) =>
    typeof value === 'string' &&
    (WALL_CLOCK.test(value) || (allow24 && value === '24:00'));

// Returns a deep-frozen copy so later mutation cannot bypass the checks.
function validatedWeekly(days, timeZone) {
    if (!isValidTimeZone(timeZone)) {
        throw new RangeError(`Invalid time zone ${timeZone}`);
    }
    if (days === null || typeof days !== 'object' || Array.isArray(days)) {
        throw new RangeError('Weekly days must be an object');
    }
    const copy = {};
    for (const [key, ranges] of Object.entries(days)) {
        if (!DAY_KEYS.includes(key)) {
            throw new RangeError(`Unknown day ${key}`);
        }
        if (!Array.isArray(ranges)) {
            throw new RangeError(`Ranges of ${key} must be an array`);
        }
        copy[key] = Object.freeze(
            ranges.map((range) => {
                if (
                    !Array.isArray(range) ||
                    range.length !== 2 ||
                    !isWallClock(range[0], false) ||
                    !isWallClock(range[1], true)
                ) {
                    throw new RangeError(
                        `Invalid time range ${JSON.stringify(range)}`,
                    );
                }
                const [start, end] = range;
                if (minutesOfDay(end) <= minutesOfDay(start)) {
                    throw new RangeError(
                        `Time range ${start}-${end} must end after it starts`,
                    );
                }
                return Object.freeze([start, end]);
            }),
        );
    }
    return Object.freeze(copy);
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
    weekly: (set, from, to) => {
        const [{ days, timeZone }] = set.args;
        const intervals = [];
        const last = localDate(to, timeZone);
        for (
            let date = localDate(from, timeZone).subtract({ days: 1 });
            Temporal.PlainDate.compare(date, last) <= 0;
            date = date.add({ days: 1 })
        ) {
            for (const [start, end] of days[DAY_KEYS[date.dayOfWeek - 1]] ??
                []) {
                intervals.push({
                    start: wallClockInstant(date, start, timeZone),
                    end: wallClockInstant(date, end, timeZone),
                });
            }
        }
        return clipIntervals(unionOfIntervals(intervals), from, to);
    },
};

const FIRST_CHUNK_HOURS = 24 * 30;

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

    /**
     * A shift that maps this set onto itself: zero for `always` and `never`,
     * a week for weekly sets (in wall-clock time, so DST moves it by the
     * offset change); null with explicit Intervals.
     * @returns {Temporal.Duration | null}
     */
    get period() {
        if (this.#op === 'intervals') return null;
        if (this.#op === 'weekly') return Temporal.Duration.from({ days: 7 });
        let longest = new Temporal.Duration();
        for (const arg of this.#args) {
            const period = arg.period;
            if (!period) return null;
            if (Temporal.Duration.compare(period, longest) > 0)
                longest = period;
        }
        return longest;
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

    /**
     * Recurring weekly wall-clock ranges in a time zone.
     * @param {{mon?, tue?, wed?, thu?, fri?, sat?, sun?: Array<[string, string]>}} days 'HH:MM' ranges; '24:00' allowed as an end
     * @param {string} timeZone
     * @throws {RangeError} on an unknown day, malformed time, empty range or invalid zone
     */
    static weekly(days, timeZone) {
        return new TimeSet('weekly', [
            Object.freeze({ days: validatedWeekly(days, timeZone), timeZone }),
        ]);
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

    /** Total length of intervals(from, to), balanced to days of 24 h. */
    measure(from, to) {
        return nanosecondsToDuration(this.measureNanoseconds(from, to));
    }

    /** Total length of intervals(from, to) in nanoseconds. @returns {bigint} */
    measureNanoseconds(from, to) {
        return this.intervals(from, to).reduce(
            (sum, { start, end }) => sum + nanosecondsBetween(start, end),
            0n,
        );
    }

    /**
     * Intervals of this set from `start` on, in order, whose lengths add up to
     * the exact `amount`; the last is cut short. A far `limit` costs nothing
     * while the amount fits early.
     * @param {Temporal.Duration} amount years and months throw RangeError
     * @returns {Interval[] | null} null if the amount does not fit before `limit`
     */
    take(start, amount, limit) {
        let remaining = durationNanoseconds(exactDuration(amount));
        const taken = [];
        let cursor = start;
        let chunkHours = FIRST_CHUNK_HOURS;
        while (remaining > 0n && compare(cursor, limit) < 0) {
            const chunkEnd = earlier(cursor.add({ hours: chunkHours }), limit);
            for (const interval of this.intervals(cursor, chunkEnd)) {
                if (remaining <= 0n) break;
                const length = nanosecondsBetween(interval.start, interval.end);
                const used = length < remaining ? length : remaining;
                const end = addNanoseconds(interval.start, used);
                remaining -= used;
                const last = taken.at(-1);
                if (last && compare(last.end, interval.start) === 0)
                    last.end = end;
                else taken.push({ start: interval.start, end });
            }
            cursor = chunkEnd;
            chunkHours *= 2;
        }
        return remaining > 0n ? null : taken;
    }

    /**
     * Mirror of `take`: Intervals of this set before `end`, in ascending
     * order, whose lengths add up to the exact `amount`; the earliest is cut
     * short.
     * @param {Temporal.Duration} amount years and months throw RangeError
     * @returns {Interval[] | null} null if the amount does not fit after `limit`
     */
    takeBefore(end, amount, limit) {
        let remaining = durationNanoseconds(exactDuration(amount));
        const taken = [];
        let cursor = end;
        let chunkHours = FIRST_CHUNK_HOURS;
        while (remaining > 0n && compare(cursor, limit) > 0) {
            const chunkStart = later(
                cursor.subtract({ hours: chunkHours }),
                limit,
            );
            for (const interval of this.intervals(
                chunkStart,
                cursor,
            ).reverse()) {
                if (remaining <= 0n) break;
                const length = nanosecondsBetween(interval.start, interval.end);
                const used = length < remaining ? length : remaining;
                const start = addNanoseconds(interval.end, -used);
                remaining -= used;
                const first = taken[0];
                if (first && compare(first.start, interval.end) === 0)
                    first.start = start;
                else taken.unshift({ start, end: interval.end });
            }
            cursor = chunkStart;
            chunkHours *= 2;
        }
        return remaining > 0n ? null : taken;
    }
}
