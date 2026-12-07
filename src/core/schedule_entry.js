import {
    Temporal,
    addNanoseconds,
    durationNanoseconds,
    exactDuration,
    formatEffort,
    isExactDuration,
    nanosecondsBetween,
    nanosecondsToDuration,
} from '../time/temporal_utils.js';
import { takeAfter, takeBefore } from './availability.js';
import { describeLimit } from './limits.js';
import {
    SEARCH_LIMIT_YEARS,
    earliestOf,
    latestOf,
    latestResolved,
} from './propagators.js';
import { plannedSpan } from './scheduled.js';

const failed = (entry, code, message) => ({
    scheduled: [],
    problems: [{ code, message, ids: [entry.id] }],
});

const noAvailableTime = (entry) =>
    failed(
        entry,
        'no-available-time',
        `${entry.id} finds no available time within ${SEARCH_LIMIT_YEARS} years`,
    );

function missingLatestEnd(entry, planned) {
    const message =
        planned.end.latest.length > 0
            ? `${entry.id} has no usable latest end`
            : `${entry.id} needs an earliest start or a latest end`;
    return failed(entry, 'missing-limit', message);
}

function effortFailure(entry, planned) {
    if (entry.kind !== 'task') return undefined;
    if (planned.effort.sign <= 0)
        return failed(
            entry,
            'non-positive-effort',
            `${entry.id} needs a positive effort`,
        );
    if (!isExactDuration(planned.effort))
        return failed(
            entry,
            'non-exact-effort',
            `${entry.id} has an effort in months or years`,
        );
    return undefined;
}

const succeeded = (planned, intervals) => ({
    scheduled: intervals.map(({ start, end }) => ({
        planned: planned.id,
        start,
        end,
    })),
    problems: [],
});

/**
 * From `start` on. One take for the whole effort: the remaining effort
 * directly follows the done part.
 */
function scheduleSlotFrom(state, entry, planned, start) {
    if (entry.kind === 'milestone')
        return succeeded(planned, [{ start, end: start }]);
    const intervals = takeAfter(state, start, planned.effort);
    return intervals ? succeeded(planned, intervals) : noAvailableTime(entry);
}

/** Ending by `end`, the done part directly before the remaining effort. */
function scheduleSlotBefore(state, entry, planned, end) {
    if (entry.kind === 'milestone')
        return succeeded(planned, [{ start: end, end }]);
    const intervals = takeBefore(state, end, planned.effort);
    return intervals ? succeeded(planned, intervals) : noAvailableTime(entry);
}

/** The start from which `effort` ends at `end`, for an earliest end. */
function startForEnd(state, entry, planned, end) {
    if (!end || entry.kind === 'milestone') return end;
    return takeBefore(state, end, planned.effort)?.[0]?.start ?? end;
}

function missingEarliest(entry, planned) {
    const edge = planned.start.earliest.length > 0 ? 'start' : 'end';
    return failed(
        entry,
        'missing-limit',
        `${entry.id} has no usable earliest ${edge}`,
    );
}

/**
 * The first start from which the PlannedSlots, back to back, end at
 * `lastEnd`; undefined without it or for an unschedulable effort.
 */
function firstStartForLastEnd(state, entry, plannedLimits, lastEnd) {
    let end = lastEnd;
    for (const { planned } of plannedLimits.toReversed()) {
        if (!end || effortFailure(entry, planned)) return undefined;
        end = startForEnd(state, entry, planned, end);
    }
    return end;
}

/**
 * The earliest allowed start: the first PlannedSlot's own earliest start, or
 * without one the start that meets the last earliest end; `limit` is the
 * limit that sets it (from `setBy` of the resolved limits).
 * @returns {{ instant: Temporal.Instant, limit: object } | undefined}
 */
export function earliestAllowedStart(state, entry, plannedLimits) {
    const [{ planned, limits }] = plannedLimits;
    const lastLimits = plannedLimits.at(-1).limits;
    return latestResolved([
        { instant: limits.earliestStart, limit: limits.setBy?.earliestStart },
        {
            instant:
                planned.start.earliest.length === 0 &&
                firstStartForLastEnd(
                    state,
                    entry,
                    plannedLimits,
                    lastLimits.earliestEnd,
                ),
            limit: lastLimits.setBy?.earliestEnd,
        },
        {
            instant:
                !effortFailure(entry, planned) &&
                startForEnd(state, entry, planned, limits.earliestEnd),
            limit: limits.setBy?.earliestEnd,
        },
    ]);
}

/**
 * `instant` moved by `duration` of available time (elapsed time for a
 * milestone), later for `direction` 1, earlier for -1; unmoved where the
 * available time runs out.
 */
export function shiftInAvailableTime(
    state,
    entry,
    instant,
    duration,
    direction,
) {
    if (entry.kind === 'milestone') {
        const nanoseconds = durationNanoseconds(exactDuration(duration));
        return addNanoseconds(instant, BigInt(direction) * nanoseconds);
    }
    const shifted =
        direction > 0
            ? takeAfter(state, instant, duration)?.at(-1)?.end
            : takeBefore(state, instant, duration)?.[0]?.start;
    return shifted ?? instant;
}

/**
 * The first start a placement asks for, no earlier than the earliest
 * allowed start; a `+` placement gives way where the last end would be late.
 */
function placedFirstStart(state, entry, plannedLimits, placement) {
    const allowedStart = earliestAllowedStart(
        state,
        entry,
        plannedLimits,
    )?.instant;
    if (!allowedStart || !placement) return allowedStart;
    const { endLatest } = plannedLimits.at(-1).limits;
    const { sign, duration } = placement;
    const startFor = (lastEnd) =>
        firstStartForLastEnd(state, entry, plannedLimits, lastEnd);
    const requestedStart =
        sign > 0
            ? earliestOf([
                  shiftInAvailableTime(state, entry, allowedStart, duration, 1),
                  startFor(endLatest),
              ])
            : startFor(
                  shiftInAvailableTime(state, entry, endLatest, duration, -1),
              );
    return latestOf([allowedStart, requestedStart]);
}

/**
 * First to last, each starting no earlier than the previous one ends and
 * early enough for its earliest end only if that needs a later start. The
 * first starts at its earliest allowed start or where the placement puts it.
 */
function scheduleForward(state, entry, plannedLimits, placement) {
    const firstStart = placedFirstStart(state, entry, plannedLimits, placement);
    let previousEnd;
    return plannedLimits.map(({ planned, limits }, index) => {
        const failure = effortFailure(entry, planned);
        const start = latestOf([
            limits.earliestStart,
            index === 0 ? firstStart : previousEnd,
            !failure && startForEnd(state, entry, planned, limits.earliestEnd),
        ]);
        if (!start) return missingEarliest(entry, planned);
        const result =
            failure ?? scheduleSlotFrom(state, entry, planned, start);
        previousEnd = result.scheduled.at(-1)?.end ?? previousEnd;
        return result;
    });
}

/**
 * Last to first, each ending no later than the next one starts. The last
 * ends at its latest end or where the placement puts it.
 */
function scheduleBackward(state, entry, plannedLimits, placement) {
    const { endLatest } = plannedLimits.at(-1).limits;
    let nextStart =
        placement &&
        endLatest &&
        shiftInAvailableTime(state, entry, endLatest, placement.duration, -1);
    return plannedLimits
        .toReversed()
        .map(({ planned, limits }) => {
            const end = earliestOf([limits.endLatest, nextStart]);
            if (!end) return missingLatestEnd(entry, planned);
            const result =
                effortFailure(entry, planned) ??
                scheduleSlotBefore(state, entry, planned, end);
            nextStart = result.scheduled[0]?.start ?? nextStart;
            return result;
        })
        .reverse();
}

/**
 * From its earliest start to its latest end, but not before its earliest
 * end: earliest limits win (conflict policy A). Without a usable latest end
 * it ends at its earliest end.
 */
function scheduleGroup(entry, planned, limits) {
    const start = limits.earliestStart;
    const end = latestOf([limits.endLatest, limits.earliestEnd]);
    if (!start || !end)
        return failed(
            entry,
            'missing-limit',
            `${entry.id} needs a usable earliest start and latest end`,
        );
    if (Temporal.Instant.compare(end, start) < 0)
        return failed(
            entry,
            'empty-group',
            `${entry.id} ends before it starts`,
        );
    return succeeded(planned, [{ start, end }]);
}

/** The limits in `limits` that resolve to an instant before `instant`. */
function missedBy(instant, limits, resolve, isMissed = () => true) {
    return limits.flatMap((limit) => {
        const limitInstant = resolve(limit);
        return limitInstant &&
            Temporal.Instant.compare(instant, limitInstant) > 0 &&
            isMissed(limitInstant)
            ? [{ limit, instant: limitInstant }]
            : [];
    });
}

const lateProblem = (state, entry, verb, instant, { limit, instant: at }) => ({
    code: 'late',
    message: `${entry.id} ${verb} ${formatEffort(nanosecondsToDuration(nanosecondsBetween(at, instant)))} after its limit ${describeLimit(limit, state.timeZone)}`,
    ids: [entry.id],
});

/**
 * One `late` problem per own `latest` limit a scheduled PlannedSlot misses,
 * dropped conflict anchors included.
 * @param {(limit: object) => Temporal.Instant | undefined} resolve
 */
export function lateProblems(state, entry, resolve) {
    return entry.planned.flatMap((planned) => {
        const span = plannedSpan(entry, planned.id);
        if (!span) return [];
        // A task's start limit counts as missed only when available time
        // lies between it and the start.
        const hasAvailableTime = (limitInstant) =>
            entry.kind !== 'task' ||
            state.availability.measure(limitInstant, span.start).sign > 0;
        return [
            ...missedBy(
                span.start,
                planned.start.latest,
                resolve,
                hasAvailableTime,
            ).map((missed) =>
                lateProblem(state, entry, 'starts', span.start, missed),
            ),
            ...missedBy(span.end, planned.end.latest, resolve).map((missed) =>
                lateProblem(state, entry, 'ends', span.end, missed),
            ),
        ];
    });
}

/**
 * The earliest own end `latest` limit a scheduled PlannedSlot misses, dropped
 * conflict anchors included.
 * @param {(limit: object) => Temporal.Instant | undefined} resolve
 * @returns {{ instant: Temporal.Instant, limit: object } | null}
 */
export function missedEndLatest(entry, resolve) {
    const missed = entry.planned.flatMap((planned) => {
        const span = plannedSpan(entry, planned.id);
        return span ? missedBy(span.end, planned.end.latest, resolve) : [];
    });
    return missed.reduce(
        (first, next) =>
            !first || Temporal.Instant.compare(next.instant, first.instant) < 0
                ? next
                : first,
        null,
    );
}

/** Scheduled from an earliest limit on its first start or last end. */
export const isScheduledForward = (entry) =>
    entry.planned[0].start.earliest.length > 0 ||
    entry.planned.at(-1).end.earliest.length > 0;

const mergeResults = (results) => ({
    scheduled: results.flatMap((result) => result.scheduled),
    problems: results.flatMap((result) => result.problems),
});

/**
 * The limit a placement is measured from, when the entry lacks it: a `+`
 * placement needs an earliest start (an entry scheduled from its start), a
 * `-` one a latest end. An entry scheduled from its end without a latest end
 * is `missing-limit` already.
 * @returns {'earliest start'|'latest end'|undefined}
 */
function missingPlacementLimit(entry, plannedLimits, isForward) {
    if (!entry.placement) return undefined;
    if (entry.placement.sign > 0)
        return isForward ? undefined : 'earliest start';
    if (!isForward || plannedLimits.at(-1).limits.endLatest) return undefined;
    return 'latest end';
}

/**
 * Schedules an entry's PlannedSlots one after another: a group spans its
 * limits; a task or milestone with an earliest limit on its first start or
 * its last end as early as possible, else as late as possible.
 * @param {(planned: object) => {
 *   earliestStart?: Temporal.Instant,
 *   earliestEnd?: Temporal.Instant,
 *   endLatest?: Temporal.Instant,
 *   setBy?: object,
 * }} limitsOf per PlannedSlot and its index: the resolved instants to
 *   schedule by and optionally the limit behind each
 * @returns {{ scheduled: object[], problems: object[] }}
 */
export function scheduleEntry(state, entry, limitsOf) {
    if (entry.planned.length === 0) return { scheduled: [], problems: [] };
    const plannedLimits = entry.planned.map((planned, index) => ({
        planned,
        limits: limitsOf(planned, index),
    }));
    if (entry.kind === 'group')
        return mergeResults(
            plannedLimits.map(({ planned, limits }) =>
                scheduleGroup(entry, planned, limits),
            ),
        );
    const isForward = isScheduledForward(entry);
    const missing = missingPlacementLimit(entry, plannedLimits, isForward);
    const placement = missing ? null : entry.placement;
    const results = isForward
        ? scheduleForward(state, entry, plannedLimits, placement)
        : scheduleBackward(state, entry, plannedLimits, placement);
    if (missing)
        results.push(
            failed(
                entry,
                'unusable-placement',
                `${entry.id} has a placement but no ${missing}`,
            ),
        );
    return mergeResults(results);
}
