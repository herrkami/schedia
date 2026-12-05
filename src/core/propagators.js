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
import { effortSplit } from './progress.js';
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
 * The latest end a dependent's `from` reference imposes on one PlannedSlot
 * of its target, given the instant the dependent must start by. A `.start`
 * reference limits only the first PlannedSlot, and only before it has done
 * effort: a started PlannedSlot meets it. It limits no group: a group's end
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
    if (effortSplit(target).get(planned.id).done.sign > 0) return undefined;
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
export function slackBetween(earliest, latest, availability, kind) {
    if (!earliest || !latest) return null;
    if (kind !== 'task')
        return nanosecondsToDuration(nanosecondsBetween(earliest, latest));
    if (Temporal.Instant.compare(earliest, latest) <= 0)
        return availability.measure(earliest, latest);
    return availability.measure(latest, earliest).negated();
}
