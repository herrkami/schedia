import {
    Temporal,
    addNanoseconds,
    durationNanoseconds,
    exactDuration,
} from '../time/temporal_utils.js';
import { scheduledEnd, scheduledStart } from './state.js';

/** Instant of a reference to a scheduled target, or undefined if it has none. */
export function resolveReference(target, bound) {
    const instant =
        bound.at === 'start' ? scheduledStart(target) : scheduledEnd(target);
    if (!instant || !bound.offset) return instant;
    return addNanoseconds(
        instant,
        durationNanoseconds(exactDuration(bound.offset)),
    );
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
