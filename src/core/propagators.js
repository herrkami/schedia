import { Temporal } from '../time/temporal_utils.js';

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
