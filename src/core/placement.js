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

const placed = (planned, intervals) => ({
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
function placeFrom(state, entry, planned, start) {
    if (entry.kind === 'milestone')
        return placed(planned, [{ start, end: start }]);
    const intervals = takeAfter(state, start, planned.effort);
    return intervals ? placed(planned, intervals) : noAvailableTime(entry);
}

/** Ending by `end`, the done part directly before the remaining effort. */
function placeBefore(state, entry, planned, end) {
    if (entry.kind === 'milestone')
        return placed(planned, [{ start: end, end }]);
    const intervals = takeBefore(state, end, planned.effort);
    return intervals ? placed(planned, intervals) : noAvailableTime(entry);
}

/** First to last, each starting no earlier than the previous one ends. */
function placeForward(state, entry, plannedLimits) {
    let previousEnd;
    return plannedLimits.map(({ planned, limits }) => {
        const start = latestOf([limits.earliestStart, previousEnd]);
        if (!start)
            return failed(
                entry,
                'missing-limit',
                `${entry.id} has no usable earliest start`,
            );
        const placement =
            effortFailure(entry, planned) ??
            placeFrom(state, entry, planned, start);
        previousEnd = placement.scheduled.at(-1)?.end ?? previousEnd;
        return placement;
    });
}

/** Last to first, each ending no later than the next one starts. */
function placeBackward(state, entry, plannedLimits) {
    let nextStart;
    return plannedLimits
        .toReversed()
        .map(({ planned, limits }) => {
            const end = earliestOf([limits.endLatest, nextStart]);
            if (!end) return missingLatestEnd(entry, planned);
            const placement =
                effortFailure(entry, planned) ??
                placeBefore(state, entry, planned, end);
            nextStart = placement.scheduled[0]?.start ?? nextStart;
            return placement;
        })
        .reverse();
}

function placeGroup(entry, planned, { earliestStart: start, endLatest: end }) {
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
    return placed(planned, [{ start, end }]);
}

/** One `late` problem per resolved limit that `instant` lies after. */
function missedLimits(state, entry, verb, instant, resolvedLimits) {
    return resolvedLimits
        .filter(
            (resolved) =>
                resolved.instant &&
                Temporal.Instant.compare(instant, resolved.instant) > 0,
        )
        .map(({ limit, instant: limitInstant }) => {
            const excess = formatEffort(
                nanosecondsToDuration(
                    nanosecondsBetween(limitInstant, instant),
                ),
            );
            const missed = describeLimit(limit, state.timeZone);
            return {
                code: 'late',
                message: `${entry.id} ${verb} ${excess} after its limit ${missed}`,
                ids: [entry.id],
            };
        });
}

/**
 * Places an entry's PlannedSlots one after another: a group spans its
 * limits; a task or milestone with an earliest limit on its first start as
 * early as possible, else as late as possible.
 * @param {(planned: object) => {
 *   earliestStart?: Temporal.Instant,
 *   endLatest?: Temporal.Instant,
 *   startLatestLimits: { limit: object, instant?: Temporal.Instant }[],
 *   endLatestLimits: { limit: object, instant?: Temporal.Instant }[],
 * }} limitsOf per PlannedSlot: the instants to place from and to, and its
 *   resolved own `latest` limits, each missed one a `late` problem
 * @returns {{ scheduled: object[], problems: object[] }}
 */
export function placeEntry(state, entry, limitsOf) {
    const plannedLimits = entry.planned.map((planned) => ({
        planned,
        limits: limitsOf(planned),
    }));
    let placements;
    if (entry.kind === 'group')
        placements = plannedLimits.map(({ planned, limits }) =>
            placeGroup(entry, planned, limits),
        );
    else if (entry.planned[0].start.earliest.length > 0)
        placements = placeForward(state, entry, plannedLimits);
    else placements = placeBackward(state, entry, plannedLimits);

    const problems = placements.flatMap((placement, index) => {
        const { scheduled } = placement;
        if (scheduled.length === 0) return placement.problems;
        const { startLatestLimits, endLatestLimits } =
            plannedLimits[index].limits;
        return [
            ...missedLimits(
                state,
                entry,
                'starts',
                scheduled[0].start,
                startLatestLimits,
            ),
            ...missedLimits(
                state,
                entry,
                'ends',
                scheduled.at(-1).end,
                endLatestLimits,
            ),
        ];
    });
    return {
        scheduled: placements.flatMap((placement) => placement.scheduled),
        problems,
    };
}
