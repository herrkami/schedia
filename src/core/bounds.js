import {
    Temporal,
    formatEffort,
    formatTime,
    nanosecondsBetween,
    nanosecondsToDuration,
} from '../time/temporal_utils.js';

/** A fixed bound, as opposed to a reference. */
export const isFixed = (bound) => bound instanceof Temporal.Instant;

/**
 * A bound as a spec writes it (`A.end + 2d`), e.g. for a problem message;
 * given `nameOf` (entry id to name), as a label (`end of Draft + 2d`).
 */
export function describeBound(bound, timeZone, nameOf) {
    if (isFixed(bound)) return formatTime(bound, timeZone);
    const text = nameOf
        ? `${bound.at} of ${nameOf(bound.ref)}`
        : `${bound.ref}.${bound.at}`;
    if (!bound.offset || bound.offset.sign === 0) return text;
    const sign = bound.offset.sign < 0 ? '-' : '+';
    return `${text} ${sign} ${formatEffort(bound.offset.abs())}`;
}

/**
 * What sets a latest end: the earliest resolved `until` bound, else the
 * dependent behind `dependentsLimit`. An own bound wins a tie, then the first
 * in list order.
 * @returns {{ until: object } | { dependent: string } | null}
 */
export function latestEndSetBy(until, dependentsLimit, dependent) {
    let own;
    for (const candidate of until)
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
        return { until: own.bound };
    return dependentsLimit && dependent ? { dependent } : null;
}

/** One `late` problem per resolved `until` bound that `end` misses. */
export function lateProblems(state, entry, end, until) {
    return until
        .filter(
            ({ instant }) =>
                instant && Temporal.Instant.compare(end, instant) > 0,
        )
        .map(({ bound, instant }) => {
            const excess = formatEffort(
                nanosecondsToDuration(nanosecondsBetween(instant, end)),
            );
            const missed = describeBound(bound, state.timeZone);
            return {
                code: 'late',
                message: `${entry.id} ends ${excess} after its until bound ${missed}`,
                ids: [entry.id],
            };
        });
}
