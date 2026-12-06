import {
    Temporal,
    add,
    addNanoseconds,
    durationNanoseconds,
    exactDuration,
    formatEffort,
    formatTime,
    isExactDuration,
    nanosecondsBetween,
    nanosecondsToDuration,
} from '../time/temporal_utils.js';
import { SEARCH_LIMIT_YEARS } from './propagators.js';
import { scheduledEnd, scheduledStart } from './state.js';

/** A fixed limit, as opposed to an anchor. */
export const isFixed = (limit) => limit instanceof Temporal.Instant;

/** The anchors of every edge limit of every PlannedSlot of an entry. */
export function anchorsOf(entry) {
    const anchors = [];
    for (const planned of entry.planned) {
        for (const edge of [planned.start, planned.end]) {
            for (const limit of [...edge.earliest, ...edge.latest]) {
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

/**
 * What sets a latest end: the earliest resolved own `end.latest` limit, else
 * the dependent behind `dependentsLimit`. An own limit wins a tie, then the
 * first in list order.
 * @param {{ limit: object, instant?: Temporal.Instant }[]} endLatest
 * @returns {{ limit: object } | { dependent: string } | null}
 */
export function latestEndSetBy(endLatest, dependentsLimit, dependent) {
    let own;
    for (const candidate of endLatest)
        if (
            candidate.instant &&
            (!own ||
                Temporal.Instant.compare(candidate.instant, own.instant) < 0)
        )
            own = candidate;
    if (
        own &&
        (!dependentsLimit ||
            Temporal.Instant.compare(own.instant, dependentsLimit) <= 0)
    )
        return { limit: own.limit };
    return dependentsLimit && dependent ? { dependent } : null;
}

/** One `late` problem per resolved `end.latest` limit that `end` misses. */
export function lateProblems(state, entry, end, endLatest) {
    return endLatest
        .filter(
            ({ instant }) =>
                instant && Temporal.Instant.compare(end, instant) > 0,
        )
        .map(({ limit, instant }) => {
            const excess = formatEffort(
                nanosecondsToDuration(nanosecondsBetween(instant, end)),
            );
            const missed = describeLimit(limit, state.timeZone);
            return {
                code: 'late',
                message: `${entry.id} ends ${excess} after its limit ${missed}`,
                ids: [entry.id],
            };
        });
}
