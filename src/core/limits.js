import {
    Temporal,
    add,
    addNanoseconds,
    durationNanoseconds,
    exactDuration,
    formatEffort,
    formatTime,
    isExactDuration,
} from '../time/temporal_utils.js';
import { SEARCH_LIMIT_YEARS } from './propagators.js';
import { scheduledEnd, scheduledStart } from './scheduled.js';

/** A fixed limit, as opposed to an anchor. */
export const isFixed = (limit) => limit instanceof Temporal.Instant;

/**
 * An entry with an earliest limit on its first start or its last end; a
 * task or milestone with one is placed as early as possible.
 */
export const hasEarliestLimit = (entry) =>
    entry.planned[0].start.earliest.length > 0 ||
    entry.planned.at(-1).end.earliest.length > 0;

/**
 * The anchors in the `lists` of every edge of every PlannedSlot of an
 * entry.
 * @param {('earliest' | 'latest')[]} lists
 */
export function anchorsOf(entry, lists = ['earliest', 'latest']) {
    const anchors = [];
    for (const planned of entry.planned) {
        for (const edge of [planned.start, planned.end]) {
            for (const limit of lists.flatMap((list) => edge[list])) {
                if (!isFixed(limit))
                    anchors.push({ ref: limit.ref, edge: limit.edge });
            }
        }
    }
    return anchors;
}

/** An anchor whose gap `shiftByGap` can apply in `state`. */
export const isUsableGap = ({ gap, gapIn }, state) =>
    isExactDuration(gap) && (!gapIn || state.timeSets.has(gapIn));

/**
 * Moves `instant` by the gap of an anchor: `direction` +1 for `after`, -1 for
 * `before`. A gap in a TimeSet counts only that TimeSet's time.
 * @returns {Temporal.Instant | undefined} undefined for an unusable gap or a
 *   TimeSet with too little time
 */
export function shiftByGap(instant, limit, state, direction) {
    if (!isUsableGap(limit, state)) return undefined;
    const { gap, gapIn } = limit;
    if (gap.sign === 0) return instant;
    if (!gapIn) {
        const nanoseconds = durationNanoseconds(exactDuration(gap));
        return addNanoseconds(instant, BigInt(direction) * nanoseconds);
    }
    const timeSet = state.timeSets.get(gapIn);
    if (direction > 0) {
        const until = add(instant, SEARCH_LIMIT_YEARS, 'year', state.timeZone);
        return timeSet.take(instant, gap, until)?.at(-1).end;
    }
    const since = add(instant, -SEARCH_LIMIT_YEARS, 'year', state.timeZone);
    return timeSet.takeBefore(instant, gap, since)?.[0].start;
}

/**
 * The instant an anchor limit stands for: the scheduled edge of its entry,
 * moved by the gap.
 * @returns {Temporal.Instant | undefined} undefined if the entry is not placed
 */
export function resolveAnchor(target, limit, state) {
    const edge =
        limit.edge === 'start' ? scheduledStart(target) : scheduledEnd(target);
    if (!edge) return undefined;
    return shiftByGap(edge, limit, state, limit.side === 'after' ? 1 : -1);
}

/**
 * A limit as a spec writes it (`1d after design.end`), e.g. for a problem
 * message; given `nameOf` (entry id to name), as a label (`1d after end of
 * Design`).
 */
export function describeLimit(limit, timeZone, nameOf) {
    if (isFixed(limit)) return formatTime(limit, timeZone);
    const edge = nameOf
        ? `${limit.edge} of ${nameOf(limit.ref)}`
        : `${limit.ref}.${limit.edge}`;
    if (limit.gap.sign === 0) return edge;
    const gapIn = limit.gapIn ? ` in ${limit.gapIn}` : '';
    return `${formatEffort(limit.gap)} ${limit.side} ${edge}${gapIn}`;
}
