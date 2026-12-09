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

/** A fixed limit, as opposed to a dependency. */
export const isFixed = (limit) => limit instanceof Temporal.Instant;

/**
 * Where the own times of `edge` stand: the `earliest` list of the first
 * start or the `latest` list of the last end, as `{ index, edge, list }`.
 */
export function ownTimeListOf(entry, edge) {
    return edge === 'start'
        ? { index: 0, edge, list: 'earliest' }
        : { index: entry.planned.length - 1, edge, list: 'latest' };
}

/** Whether `edge` of the entry has a time of its own, as a time edit writes it. */
export function hasOwnTime(entry, edge) {
    const at = ownTimeListOf(entry, edge);
    return entry.planned[at.index][at.edge][at.list].some(isFixed);
}

/**
 * The own time of `edge` that counts, or null: the latest in an `earliest`
 * list, the earliest in a `latest` list.
 */
export function ownTimeOf(entry, edge) {
    const at = ownTimeListOf(entry, edge);
    const sign = at.list === 'earliest' ? 1 : -1;
    return entry.planned[at.index][at.edge][at.list]
        .filter(isFixed)
        .reduce(
            (best, time) =>
                !best || sign * Temporal.Instant.compare(time, best) > 0
                    ? time
                    : best,
            null,
        );
}

/**
 * The dependencies in the `lists` of every edge of every PlannedSlot of an
 * entry.
 * @param {('earliest' | 'latest')[]} lists
 */
export function dependenciesOf(entry, lists = ['earliest', 'latest']) {
    const dependencies = [];
    for (const planned of entry.planned) {
        for (const edge of [planned.start, planned.end]) {
            for (const limit of lists.flatMap((list) => edge[list])) {
                if (!isFixed(limit))
                    dependencies.push({ ref: limit.ref, edge: limit.edge });
            }
        }
    }
    return dependencies;
}

/**
 * The dependencies of the entry's first start and last end, with the edge and
 * list holding them.
 * @returns {{ edge: 'start' | 'end', list: 'earliest' | 'latest', limit: object }[]}
 */
export function outerDependencies(entry) {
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
 * Every dependency of the entry with the index of its PlannedSlot, the edge and
 * the list holding it, inner PlannedSlot edges included.
 * @returns {{ planned: number, edge: 'start' | 'end', list: 'earliest' | 'latest', limit: object }[]}
 */
export function dependencyLimitsOf(entry) {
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
 * The dependency on the `side` of `ref` (`{ id, edge }`) in the `list` of the
 * entry's first start or last end (`edge`), as an `offset` edit names it.
 */
export function findDependency(entry, { edge, list, ref, side }) {
    const planned = edge === 'start' ? entry.planned[0] : entry.planned.at(-1);
    return planned?.[edge][list].find(
        (limit) =>
            !isFixed(limit) &&
            limit.ref === ref.id &&
            limit.edge === ref.edge &&
            limit.side === side,
    );
}

/**
 * The list and side of a new dependency from the `tail` edge (the anchor) to
 * the `head` edge (the one it limits), each `{ edge, instant }`: end to start
 * is `earliest … after`, start to end `latest … before`, and between equal
 * edges a head at or after the tail is `earliest … after`, else
 * `latest … before`. An edge without an instant counts as following.
 */
export function dependencyTypeFor(tail, head) {
    const follows =
        tail.edge !== head.edge
            ? tail.edge === 'end'
            : !head.instant ||
              !tail.instant ||
              Temporal.Instant.compare(head.instant, tail.instant) >= 0;
    return follows
        ? { list: 'earliest', side: 'after' }
        : { list: 'latest', side: 'before' };
}

/** A dependency whose offset `shiftByOffset` can apply in `state`. */
export const isUsableOffset = ({ offset, offsetIn }, state) =>
    isExactDuration(offset) && (!offsetIn || state.timeSets.has(offsetIn));

/**
 * Moves `instant` by the offset of a dependency: `direction` +1 for `after`, -1 for
 * `before`. An offset in a TimeSet counts only that TimeSet's time.
 * @returns {Temporal.Instant | undefined} undefined for an unusable offset or a
 *   TimeSet with too little time
 */
export function shiftByOffset(instant, limit, state, direction) {
    if (!isUsableOffset(limit, state)) return undefined;
    const { offset, offsetIn } = limit;
    if (offset.sign === 0) return instant;
    if (!offsetIn) {
        const nanoseconds = durationNanoseconds(exactDuration(offset));
        return addNanoseconds(instant, BigInt(direction) * nanoseconds);
    }
    const timeSet = state.timeSets.get(offsetIn);
    if (direction > 0) {
        const until = add(instant, SEARCH_LIMIT_YEARS, 'year', state.timeZone);
        return timeSet.take(instant, offset, until)?.at(-1).end;
    }
    const since = add(instant, -SEARCH_LIMIT_YEARS, 'year', state.timeZone);
    return timeSet.takeBefore(instant, offset, since)?.[0].start;
}

/**
 * The instant a dependency limit stands for: the scheduled edge of its entry,
 * moved by the offset.
 * @returns {Temporal.Instant | undefined} undefined for an unknown or
 *   unscheduled entry or an unusable offset
 */
export function resolveDependency(limit, state) {
    const target = state.entry(limit.ref);
    if (!target) return undefined;
    const edge =
        limit.edge === 'start' ? scheduledStart(target) : scheduledEnd(target);
    if (!edge) return undefined;
    return shiftByOffset(edge, limit, state, limit.side === 'after' ? 1 : -1);
}

/** The instant of `limit` against the scheduled edges of the entries. */
export function scheduledInstant(limit, state) {
    return isFixed(limit) ? limit : resolveDependency(limit, state);
}

/**
 * The dependencies among `limits` that resolve, with their instants.
 * @returns {{ instant: Temporal.Instant, limit: object }[]}
 */
export function resolvedDependencies(limits, state) {
    return limits
        .filter((limit) => !isFixed(limit))
        .map((limit) => ({ instant: resolveDependency(limit, state), limit }))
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
    if (limit.offset.sign === 0) return edge;
    const offsetIn = limit.offsetIn ? ` in ${limit.offsetIn}` : '';
    return `${formatEffort(limit.offset)} ${limit.side} ${edge}${offsetIn}`;
}
