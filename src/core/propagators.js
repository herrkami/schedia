import {
    Temporal,
    add,
    addNanoseconds,
    durationNanoseconds,
    exactDuration,
    isExactDuration,
    nanosecondsBetween,
    nanosecondsToDuration,
} from '../time/temporal_utils.js';
import { scheduledEnd, scheduledStart } from './state.js';

export const SEARCH_LIMIT_YEARS = 10;

/** Offset of a reference in nanoseconds; undefined if it has months or years. */
export function offsetNanoseconds(bound) {
    if (!bound.offset) return 0n;
    if (!isExactDuration(bound.offset)) return undefined;
    return durationNanoseconds(exactDuration(bound.offset));
}

/** Instant of a reference to a scheduled target, or undefined if it has none. */
export function resolveReference(target, bound) {
    const instant =
        bound.at === 'start' ? scheduledStart(target) : scheduledEnd(target);
    const offset = offsetNanoseconds(bound);
    if (!instant || offset === undefined) return undefined;
    return addNanoseconds(instant, offset);
}

/** The latest of the usable from bounds. */
export function earliestStart(bounds) {
    return bounds.reduce(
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
 * Start of `planned`'s effort placed backwards to end at `latestEnd`;
 * `latestEnd` itself for zero effort (milestones, groups).
 */
export function latestStart(planned, latestEnd, availability, timeZone) {
    if (!latestEnd || !isPlaceableEffort(planned.effort)) return undefined;
    if (planned.effort.sign === 0) return latestEnd;
    const taken = availability.takeBefore(
        latestEnd,
        planned.effort,
        add(latestEnd, -SEARCH_LIMIT_YEARS, 'year', timeZone),
    );
    return taken?.[0].start;
}

/**
 * The latest end a dependent's `from` reference imposes on one PlannedSlot
 * of its target, given the instant the dependent must start by. A `.start`
 * reference limits only the first PlannedSlot, and no group: a group's end
 * follows its children, not its start.
 * @returns {Temporal.Instant | undefined}
 */
export function limitFromDependent(
    target,
    planned,
    dependentLatestStart,
    bound,
    availability,
    timeZone,
) {
    const offset = offsetNanoseconds(bound);
    if (offset === undefined) return undefined;
    const t = addNanoseconds(dependentLatestStart, -offset);
    if (bound.at === 'end') return t;
    if (target.kind === 'group' || planned !== target.planned[0])
        return undefined;
    if (!isPlaceableEffort(planned.effort)) return undefined;
    if (planned.effort.sign === 0) return t;
    const taken = availability.take(
        t,
        planned.effort,
        add(t, SEARCH_LIMIT_YEARS, 'year', timeZone),
    );
    return taken?.at(-1).end;
}

/**
 * Available time from earliest to latest start, negative when reversed;
 * elapsed time for milestones and groups. Null when either is open.
 * @returns {Temporal.Duration | null}
 */
export function slackBetween(earliestStart, latestStart, availability, kind) {
    if (!earliestStart || !latestStart) return null;
    if (kind !== 'task')
        return nanosecondsToDuration(
            nanosecondsBetween(earliestStart, latestStart),
        );
    if (Temporal.Instant.compare(earliestStart, latestStart) <= 0)
        return availability.measure(earliestStart, latestStart);
    return availability.measure(latestStart, earliestStart).negated();
}
