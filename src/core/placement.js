import { Temporal, add, isExactDuration } from '../time/temporal_utils.js';
import { lateProblems } from './limits.js';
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

const missingLimit = (entry, hasEarliestStart) =>
    failed(
        entry,
        'missing-limit',
        `${entry.id} has no usable ${hasEarliestStart ? 'earliest start' : 'latest end'}`,
    );

const scheduledSlots = (planned, intervals) =>
    intervals.map(({ start, end }) => ({ planned: planned.id, start, end }));

/**
 * Places the one PlannedSlot of a milestone or group; both ignore now.
 * @returns {{ scheduled: object[], problems: object[] }}
 */
function placeFixed(state, entry, planned, limits) {
    const { earliestStart: start, latestEnd, endLatest } = limits;
    const hasEarliestStart = planned.start.earliest.length > 0;
    if (entry.kind === 'group') {
        if (!start || !latestEnd)
            return failed(
                entry,
                'missing-limit',
                `${entry.id} needs a usable earliest start and latest end`,
            );
        if (Temporal.Instant.compare(latestEnd, start) < 0)
            return failed(
                entry,
                'empty-group',
                `${entry.id} ends before it starts`,
            );
        return {
            scheduled: scheduledSlots(planned, [{ start, end: latestEnd }]),
            problems: [],
        };
    }
    if (hasEarliestStart ? !start : !latestEnd)
        return missingLimit(entry, hasEarliestStart);
    const instant = start ?? latestEnd;
    return {
        scheduled: scheduledSlots(planned, [{ start: instant, end: instant }]),
        problems: hasEarliestStart
            ? lateProblems(state, entry, instant, endLatest)
            : [],
    };
}

/** The failure placing a task's PlannedSlot would end in before taking time. */
function taskFailure(entry, planned, limits) {
    const hasEarliestStart = planned.start.earliest.length > 0;
    if (hasEarliestStart ? !limits.earliestStart : !limits.latestEnd)
        return missingLimit(entry, hasEarliestStart);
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

/** Available Intervals for `effort` from `start` on; [] for zero effort. */
export function takeAfter(state, start, effort) {
    if (effort.sign === 0) return [];
    const limit = add(start, SEARCH_LIMIT_YEARS, 'year', state.timeZone);
    return state.availability.take(start, effort, limit);
}

/** Available Intervals for `effort` ending by `end`; [] for zero effort. */
export function takeBefore(state, end, effort) {
    if (effort.sign === 0) return [];
    const limit = add(end, -SEARCH_LIMIT_YEARS, 'year', state.timeZone);
    return state.availability.takeBefore(end, effort, limit);
}

/** Intervals of a done part and its remaining effort, joined where they touch. */
function joined(doneTaken, remainingTaken) {
    const last = doneTaken.at(-1);
    const [first, ...rest] = remainingTaken;
    if (!last || !first || !last.end.equals(first.start))
        return [...doneTaken, ...remainingTaken];
    return [
        ...doneTaken.slice(0, -1),
        { start: last.start, end: first.end },
        ...rest,
    ];
}

function taskPlacement(state, entry, planned, intervals, endLatest) {
    return {
        scheduled: scheduledSlots(planned, intervals),
        problems: lateProblems(state, entry, intervals.at(-1).end, endLatest),
    };
}

/**
 * Places a task's PlannedSlots with `start.earliest` first to last, none starting
 * before the previous one ends. A done part starts at the earliest start;
 * the remaining effort starts no earlier than now and the done part's end.
 * @param {{ planned: object, limits: object }[]} plannedLimits
 * @returns {Map<object, { scheduled: object[], problems: object[], remainingEarliestStart?: Temporal.Instant }>}
 */
function placeForward(state, entry, plannedLimits, now) {
    const placements = new Map();
    let previousEnd;
    for (const { planned, limits } of plannedLimits) {
        const earliestStart = latestOf([limits.earliestStart, previousEnd]);
        const failure = taskFailure(entry, planned, {
            ...limits,
            earliestStart,
        });
        if (failure) {
            placements.set(planned, failure);
            continue;
        }
        const { done, remaining, endLatest } = limits;
        const doneTaken = takeAfter(state, earliestStart, done);
        const remainingEarliestStart = latestOf([
            doneTaken?.at(-1)?.end ?? earliestStart,
            now,
        ]);
        const remainingTaken =
            doneTaken && takeAfter(state, remainingEarliestStart, remaining);
        if (!remainingTaken) {
            placements.set(planned, noAvailableTime(entry));
            continue;
        }
        const intervals = joined(doneTaken, remainingTaken);
        placements.set(planned, {
            ...taskPlacement(state, entry, planned, intervals, endLatest),
            remainingEarliestStart,
        });
        previousEnd = intervals.at(-1).end;
    }
    return placements;
}

/**
 * Places a task's PlannedSlots without `start.earliest`: the remaining efforts last to
 * first, each ending by its latest end and the next one's start; then those
 * starting before now or the previous one's end move forward to start there;
 * last, each done part ends where its remaining effort starts, and a fully
 * done PlannedSlot ends by its latest end and the next PlannedSlot's start.
 * For slack, a remaining effort starts no earlier than now and the end of
 * the previous one placed from its own earliest start.
 * @param {{ planned: object, limits: object }[]} plannedLimits
 * @returns {Map<object, { scheduled: object[], problems: object[], remainingEarliestStart?: Temporal.Instant }>}
 */
function placeBackward(state, entry, plannedLimits, now) {
    const placements = new Map();
    const placeable = [];
    for (const item of plannedLimits) {
        const failure = taskFailure(entry, item.planned, item.limits);
        if (failure) placements.set(item.planned, failure);
        else placeable.push(item);
    }
    const remainingTaken = new Map();
    let nextStart;
    for (const { planned, limits } of [...placeable].reverse()) {
        if (limits.remaining.sign === 0) continue;
        const latestEnd = earliestOf([limits.latestEnd, nextStart]);
        const taken = takeBefore(state, latestEnd, limits.remaining);
        remainingTaken.set(planned, taken);
        nextStart = taken?.[0].start ?? nextStart;
    }
    let previousEnd = now;
    const remainingEarliestStart = new Map();
    let earliestStart = now;
    for (const { planned, limits } of placeable) {
        remainingEarliestStart.set(planned, earliestStart);
        earliestStart =
            takeAfter(state, earliestStart, limits.remaining)?.at(-1)?.end ??
            earliestStart;
        let taken = remainingTaken.get(planned);
        if (!taken) continue;
        if (Temporal.Instant.compare(taken[0].start, previousEnd) < 0) {
            taken = takeAfter(state, previousEnd, limits.remaining);
            remainingTaken.set(planned, taken);
        }
        previousEnd = taken?.at(-1).end ?? previousEnd;
    }
    nextStart = undefined;
    for (const { planned, limits } of [...placeable].reverse()) {
        const taken = remainingTaken.has(planned)
            ? remainingTaken.get(planned)
            : [];
        const doneEnd =
            taken?.[0]?.start ?? earliestOf([limits.latestEnd, nextStart]);
        const doneTaken = taken && takeBefore(state, doneEnd, limits.done);
        if (!doneTaken) {
            placements.set(planned, noAvailableTime(entry));
            continue;
        }
        const intervals = joined(doneTaken, taken);
        placements.set(planned, {
            ...taskPlacement(
                state,
                entry,
                planned,
                intervals,
                limits.endLatest,
            ),
            remainingEarliestStart: remainingEarliestStart.get(planned),
        });
        nextStart = intervals[0].start;
    }
    return placements;
}

/**
 * Places an entry's PlannedSlots one after another, see `placeForward` and
 * `placeBackward`; milestones and groups ignore now.
 * @param {(planned: object) => {
 *   earliestStart?: Temporal.Instant,
 *   latestEnd?: Temporal.Instant,
 *   endLatest: { limit: object, instant?: Temporal.Instant }[],
 *   done: Temporal.Duration,
 *   remaining: Temporal.Duration,
 * }} limitsOf placement limits of one PlannedSlot before the sequence is
 *   applied; `endLatest`: the resolved `end.latest` limits the placement
 *   may miss
 * @returns {{
 *   scheduled: object[],
 *   problems: object[],
 *   remainingEarliestStart: Map<string, Temporal.Instant>,
 * }} `remainingEarliestStart` keyed by PlannedSlot id, for tasks
 */
export function placeSequentially(state, entry, limitsOf, now) {
    const plannedLimits = entry.planned.map((planned) => ({
        planned,
        limits: limitsOf(planned),
    }));
    let placements;
    if (entry.kind !== 'task') {
        placements = new Map(
            plannedLimits.map(({ planned, limits }) => [
                planned,
                placeFixed(state, entry, planned, limits),
            ]),
        );
    } else {
        const hasEarliestStart = ({ planned }) =>
            planned.start.earliest.length > 0;
        placements = new Map([
            ...placeForward(
                state,
                entry,
                plannedLimits.filter(hasEarliestStart),
                now,
            ),
            ...placeBackward(
                state,
                entry,
                plannedLimits.filter((item) => !hasEarliestStart(item)),
                now,
            ),
        ]);
    }
    const ordered = entry.planned.map((planned) => placements.get(planned));
    return {
        scheduled: ordered.flatMap((placement) => placement.scheduled),
        problems: ordered.flatMap((placement) => placement.problems),
        remainingEarliestStart: new Map(
            entry.planned.map((planned) => [
                planned.id,
                placements.get(planned).remainingEarliestStart,
            ]),
        ),
    };
}
