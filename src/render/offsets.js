import { describeLimit } from '../core/index.js';
import { shortDuration } from './slack.js';

/** `1d`, the offset section's label; null for a zero offset. */
export const offsetLabel = ({ offset }) =>
    offset?.sign > 0 ? shortDuration(offset) : null;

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
    `${limitHint(...args)} Shift-drag its offset handle to change the offset.`;
