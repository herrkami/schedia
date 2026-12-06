import {
    Temporal,
    add,
    isExactDuration,
    nanosecondsBetween,
    nanosecondsToDuration,
} from '../time/temporal_utils.js';
import { effortSplit } from './progress.js';

export const SEARCH_LIMIT_YEARS = 10;

/** The latest of the defined instants. */
export function latestOf(instants) {
    return instants.reduce(
        (latest, b) =>
            b && (!latest || Temporal.Instant.compare(b, latest) > 0)
                ? b
                : latest,
        undefined,
    );
}

/** The earliest of the defined instants. */
export function earliestOf(instants) {
    return instants.reduce(
        (earliest, b) =>
            b && (!earliest || Temporal.Instant.compare(b, earliest) < 0)
                ? b
                : earliest,
        undefined,
    );
}

const isPlaceableEffort = (effort) =>
    effort.sign >= 0 && isExactDuration(effort);

/**
 * Start of `effort` placed backwards to end at `latestEnd`; `latestEnd`
 * itself for zero effort (milestones, groups, fully done PlannedSlots).
 */
export function latestStart(effort, latestEnd, availability, timeZone) {
    if (!latestEnd || !isPlaceableEffort(effort)) return undefined;
    if (effort.sign === 0) return latestEnd;
    const taken = availability.takeBefore(
        latestEnd,
        effort,
        add(latestEnd, -SEARCH_LIMIT_YEARS, 'year', timeZone),
    );
    return taken?.[0].start;
}

/**
 * The latest end a dependent's `start.earliest` anchor imposes on one
 * PlannedSlot of its target, given the instant the anchored edge must be
 * reached by (the dependent's latest start with the gap taken back). A
 * `start` anchor limits only the first PlannedSlot, and only before it has
 * done effort: a started PlannedSlot meets it. It limits no group: a group's
 * end follows its children, not its start.
 * @returns {Temporal.Instant | undefined}
 */
export function limitFromDependent(
    target,
    planned,
    edgeLatest,
    edge,
    availability,
    timeZone,
) {
    if (edge === 'end') return edgeLatest;
    if (target.kind === 'group' || planned !== target.planned[0])
        return undefined;
    if (effortSplit(target).get(planned.id).done.sign > 0) return undefined;
    if (!isPlaceableEffort(planned.effort)) return undefined;
    if (planned.effort.sign === 0) return edgeLatest;
    const taken = availability.take(
        edgeLatest,
        planned.effort,
        add(edgeLatest, SEARCH_LIMIT_YEARS, 'year', timeZone),
    );
    return taken?.at(-1).end;
}

/**
 * Available time from earliest to latest start, negative when reversed;
 * elapsed time for milestones and groups. Null when either is open.
 * @returns {Temporal.Duration | null}
 */
export function slackBetween(earliest, latest, availability, kind) {
    if (!earliest || !latest) return null;
    if (kind !== 'task')
        return nanosecondsToDuration(nanosecondsBetween(earliest, latest));
    if (Temporal.Instant.compare(earliest, latest) <= 0)
        return availability.measure(earliest, latest);
    return availability.measure(latest, earliest).negated();
}
