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

const compareResolved = (a, b) =>
    Temporal.Instant.compare(a.instant, b.instant);

/** The `{ instant, limit }` with the latest defined instant, the first on ties. */
export const latestResolved = (resolved) =>
    resolved.reduce(
        (latest, next) =>
            next.instant && (!latest || compareResolved(next, latest) > 0)
                ? next
                : latest,
        undefined,
    );

/** The `{ instant, limit }` with the earliest defined instant, the first on ties. */
export const earliestResolved = (resolved) =>
    resolved.reduce(
        (earliest, next) =>
            next.instant && (!earliest || compareResolved(next, earliest) < 0)
                ? next
                : earliest,
        undefined,
    );
