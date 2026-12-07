import {
    Temporal,
    formatEffort,
    isExactDuration,
    nanosecondsBetween,
    nanosecondsToDuration,
} from '../time/temporal_utils.js';
import { takeAfter, takeBefore } from './availability.js';
import { describeLimit } from './limits.js';
import { SEARCH_LIMIT_YEARS, earliestOf, latestOf } from './propagators.js';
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
function scheduleFrom(state, entry, planned, start) {
    if (entry.kind === 'milestone')
        return succeeded(planned, [{ start, end: start }]);
    const intervals = takeAfter(state, start, planned.effort);
    return intervals ? succeeded(planned, intervals) : noAvailableTime(entry);
}

/** Ending by `end`, the done part directly before the remaining effort. */
function scheduleBefore(state, entry, planned, end) {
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
 * The first start from which the PlannedSlots, back to back, end at the last
 * one's earliest end; undefined without one or for an unschedulable effort.
 */
function firstStartForLastEnd(state, entry, plannedLimits) {
    let end = plannedLimits.at(-1).limits.earliestEnd;
    for (const { planned } of plannedLimits.toReversed()) {
        if (!end || effortFailure(entry, planned)) return undefined;
        end = startForEnd(state, entry, planned, end);
    }
    return end;
}

/**
 * First to last, each starting no earlier than the previous one ends and
 * early enough for its earliest end only if that needs a later start. A
 * first start without earliest limits starts so that the last end meets
 * its earliest.
 */
function scheduleForward(state, entry, plannedLimits) {
    const firstStart =
        entry.planned[0].start.earliest.length === 0
            ? firstStartForLastEnd(state, entry, plannedLimits)
            : undefined;
    let previousEnd;
    return plannedLimits.map(({ planned, limits }, index) => {
        const failure = effortFailure(entry, planned);
        const start = latestOf([
            limits.earliestStart,
            index === 0 ? firstStart : previousEnd,
            !failure && startForEnd(state, entry, planned, limits.earliestEnd),
        ]);
        if (!start) return missingEarliest(entry, planned);
        const scheduling =
            failure ?? scheduleFrom(state, entry, planned, start);
        previousEnd = scheduling.scheduled.at(-1)?.end ?? previousEnd;
        return scheduling;
    });
}

/** Last to first, each ending no later than the next one starts. */
function scheduleBackward(state, entry, plannedLimits) {
    let nextStart;
    return plannedLimits
        .toReversed()
        .map(({ planned, limits }) => {
            const end = earliestOf([limits.endLatest, nextStart]);
            if (!end) return missingLatestEnd(entry, planned);
            const scheduling =
                effortFailure(entry, planned) ??
                scheduleBefore(state, entry, planned, end);
            nextStart = scheduling.scheduled[0]?.start ?? nextStart;
            return scheduling;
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

/**
 * Schedules an entry's PlannedSlots one after another: a group spans its
 * limits; a task or milestone with an earliest limit on its first start or
 * its last end as early as possible, else as late as possible.
 * @param {(planned: object) => {
 *   earliestStart?: Temporal.Instant,
 *   earliestEnd?: Temporal.Instant,
 *   endLatest?: Temporal.Instant,
 * }} limitsOf per PlannedSlot: the resolved instants to schedule by
 * @returns {{ scheduled: object[], problems: object[] }}
 */
export function scheduleEntry(state, entry, limitsOf) {
    if (entry.planned.length === 0) return { scheduled: [], problems: [] };
    const plannedLimits = entry.planned.map((planned) => ({
        planned,
        limits: limitsOf(planned),
    }));
    let schedulings;
    if (entry.kind === 'group')
        schedulings = plannedLimits.map(({ planned, limits }) =>
            scheduleGroup(entry, planned, limits),
        );
    else if (
        entry.planned[0].start.earliest.length > 0 ||
        entry.planned.at(-1).end.earliest.length > 0
    )
        schedulings = scheduleForward(state, entry, plannedLimits);
    else schedulings = scheduleBackward(state, entry, plannedLimits);
    return {
        scheduled: schedulings.flatMap((scheduling) => scheduling.scheduled),
        problems: schedulings.flatMap((scheduling) => scheduling.problems),
    };
}
