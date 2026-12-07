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

/**
 * The anchors of the entry's first start and last end, with the edge and
 * list holding them.
 * @returns {{ edge: 'start' | 'end', list: 'earliest' | 'latest', limit: object }[]}
 */
export function outerAnchors(entry) {
    const outer = [
        ['start', entry.planned[0].start],
        ['end', entry.planned.at(-1).end],
    ];
    return outer.flatMap(([edge, { earliest, latest }]) =>
        Object.entries({ earliest, latest }).flatMap(([list, limits]) =>
            limits
                .filter((limit) => !isFixed(limit))
                .map((limit) => ({ edge, list, limit })),
        ),
    );
}

/**
 * Every anchor of the entry with the index of its PlannedSlot, the edge and
 * the list holding it, inner PlannedSlot edges included.
 * @returns {{ planned: number, edge: 'start' | 'end', list: 'earliest' | 'latest', limit: object }[]}
 */
export function anchorLimitsOf(entry) {
    return entry.planned.flatMap((slot, planned) =>
        ['start', 'end'].flatMap((edge) =>
            ['earliest', 'latest'].flatMap((list) =>
                slot[edge][list]
                    .filter((limit) => !isFixed(limit))
                    .map((limit) => ({ planned, edge, list, limit })),
            ),
        ),
    );
}

/**
 * The anchor to `ref` (`{ id, edge }`) in the `list` of the entry's first
 * start or last end (`edge`), as a `gap` edit names it.
 */
export function findAnchor(entry, { edge, list, ref }) {
    const planned = edge === 'start' ? entry.planned[0] : entry.planned.at(-1);
    return planned?.[edge][list].find(
        (limit) =>
            !isFixed(limit) && limit.ref === ref.id && limit.edge === ref.edge,
    );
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
 * @returns {Temporal.Instant | undefined} undefined for an unknown or
 *   unscheduled entry or an unusable gap
 */
export function resolveAnchor(limit, state) {
    const target = state.entry(limit.ref);
    if (!target) return undefined;
    const edge =
        limit.edge === 'start' ? scheduledStart(target) : scheduledEnd(target);
    if (!edge) return undefined;
    return shiftByGap(edge, limit, state, limit.side === 'after' ? 1 : -1);
}

/** The instant of `limit` against the scheduled edges of the entries. */
export function scheduledInstant(limit, state) {
    return isFixed(limit) ? limit : resolveAnchor(limit, state);
}

/**
 * The anchors among `limits` that resolve, with their instants.
 * @returns {{ instant: Temporal.Instant, limit: object }[]}
 */
export function resolvedAnchors(limits, state) {
    return limits
        .filter((limit) => !isFixed(limit))
        .map((limit) => ({ instant: resolveAnchor(limit, state), limit }))
        .filter(({ instant }) => instant);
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
