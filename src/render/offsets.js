import {
    describeLimit,
    outerDependencies,
    scheduledEnd,
    scheduledStart,
    shiftByOffset,
} from '../core/index.js';
import { shortDuration } from './slack.js';

/**
 * The offset bars of an entry: an `after` dependency in the first start's
 * `earliest` spans `[start - offset, start]`, a `before` dependency in the last
 * end's `latest` spans `[end, end + offset]`, an offset in a TimeSet the calendar
 * span it covers; a zero offset spans nothing at its edge. None for an
 * unusable offset, other dependencies, or groups.
 * @param {(instant: Temporal.Instant) => number} toX
 * @returns {{ side: 'start' | 'end', list: 'earliest' | 'latest', limit: object, x1: number, x2: number }[]}
 */
export function offsetBars(entry, state, toX) {
    if (entry.kind === 'group') return [];
    const edges = { start: scheduledStart(entry), end: scheduledEnd(entry) };
    const bars = [];
    for (const { edge, list, limit } of outerDependencies(entry)) {
        const isOutside =
            edge === 'start'
                ? list === 'earliest' && limit.side === 'after'
                : list === 'latest' && limit.side === 'before';
        if (!isOutside || !edges[edge]) continue;
        const other = shiftByOffset(
            edges[edge],
            limit,
            state,
            edge === 'start' ? -1 : 1,
        );
        if (!other) continue;
        const [x1, x2] = [edges[edge], other].map(toX).sort((a, b) => a - b);
        bars.push({ side: edge, list, limit, x1, x2 });
    }
    return bars;
}

/**
 * The part of an offset bar outside the shape `box` (`{ x, width }`), so it
 * leaves the shape's click surface free: a start offset ends at the shape's
 * left, an end offset starts at its right.
 */
export function outsideShape({ side, x1, x2 }, box) {
    if (side === 'start') {
        const end = Math.min(x2, box.x);
        return { x1: Math.min(x1, end), x2: end };
    }
    const start = Math.max(x1, box.x + box.width);
    return { x1: start, x2: Math.max(x2, start) };
}

/**
 * The outer x of the offset bars on each side of the bar, null for a side
 * without one.
 * @param {{ side: 'start' | 'end', x1: number, x2: number }[]} bars
 * @returns {{ start: number | null, end: number | null }}
 */
export function offsetEnds(bars) {
    const starts = bars.filter(({ side }) => side === 'start');
    const ends = bars.filter(({ side }) => side === 'end');
    return {
        start: starts.length ? Math.min(...starts.map(({ x1 }) => x1)) : null,
        end: ends.length ? Math.max(...ends.map(({ x2 }) => x2)) : null,
    };
}

/** `1d`, the offset bar's label. */
export const offsetLabel = ({ offset }) => shortDuration(offset);

/**
 * What the limit in the `list` of the entry's `side` demands of it, by
 * entry names, as a sentence (also the hover text of the limit's arrow): an
 * `earliest` limit or a `before` dependency is `at least` so far from the anchored
 * edge, a `latest` limit after it `at most`.
 * @param {'start' | 'end'} side
 * @param {'earliest' | 'latest'} list
 * @param {(id: string) => string} nameOf
 */
export function limitHint(entry, side, list, limit, timeZone, nameOf) {
    const verb = side === 'start' ? 'starts' : 'ends';
    const name = entry.name || entry.id;
    const bound =
        list === 'latest' && limit.side === 'after' ? 'at most' : 'at least';
    return `${name} ${verb} ${bound} ${describeLimit(limit, timeZone, nameOf)}.`;
}

export const offsetHint = (...args) =>
    `${limitHint(...args)} Drag its handle to change the offset.`;
