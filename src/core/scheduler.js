import {
    Temporal,
    add,
    durationBetween,
    formatDuration,
    isExactDuration,
} from '../time/temporal_utils.js';
import { earliestOf, earliestStart, resolveReference } from './propagators.js';

const SEARCH_LIMIT_YEARS = 10;

const sameScheduled = (a, b) =>
    a.length === b.length &&
    a.every(
        (scheduled, i) =>
            scheduled.planned === b[i].planned &&
            scheduled.start.equals(b[i].start) &&
            scheduled.end.equals(b[i].end),
    );

function lateProblem(state, entry, end, ownLatestEnd) {
    if (!ownLatestEnd || Temporal.Instant.compare(end, ownLatestEnd) <= 0)
        return [];
    const excess = formatDuration(
        durationBetween(ownLatestEnd, end, state.timeZone),
    );
    return [
        {
            code: 'late',
            message: `${entry.id} ends ${excess} after its until bound`,
            ids: [entry.id],
        },
    ];
}

/**
 * Places one PlannedSlot by its entry's kind: a task with `from` as early as
 * possible, a task without `from` as late as possible before `latestEnd`.
 * @param {import('./state.js').State} state
 * @param {{ earliestStart?: Temporal.Instant, ownLatestEnd?: Temporal.Instant }} timing
 * @param {Temporal.Instant | undefined} latestEnd
 * @returns {{ scheduled: object[], problems: object[] }}
 */
function placePlanned(state, entry, planned, timing, latestEnd) {
    const failed = (code, message) => ({
        scheduled: [],
        problems: [{ code, message, ids: [entry.id] }],
    });
    const slot = (start, end) => ({ planned: planned.id, start, end });
    const { earliestStart: start, ownLatestEnd } = timing;
    const hasFrom = planned.from.length > 0;

    if (entry.kind === 'group') {
        if (!start || !latestEnd)
            return failed(
                'missing-bound',
                `${entry.id} needs a usable from and until bound`,
            );
        if (Temporal.Instant.compare(latestEnd, start) < 0)
            return failed('empty-group', `${entry.id} ends before it starts`);
        return { scheduled: [slot(start, latestEnd)], problems: [] };
    }
    if (hasFrom ? !start : !latestEnd)
        return failed(
            'missing-bound',
            `${entry.id} has no usable ${hasFrom ? 'from' : 'until'} bound`,
        );
    if (entry.kind === 'milestone') {
        const instant = start ?? latestEnd;
        return {
            scheduled: [slot(instant, instant)],
            problems: lateProblem(state, entry, instant, ownLatestEnd),
        };
    }
    if (planned.effort.sign <= 0)
        return failed(
            'non-positive-effort',
            `${entry.id} needs a positive effort`,
        );
    if (!isExactDuration(planned.effort))
        return failed(
            'non-exact-effort',
            `${entry.id} has an effort in months or years`,
        );
    const { availability, timeZone } = state;
    const taken = hasFrom
        ? availability.take(
              start,
              planned.effort,
              add(start, SEARCH_LIMIT_YEARS, 'year', timeZone),
          )
        : availability.takeBefore(
              latestEnd,
              planned.effort,
              add(latestEnd, -SEARCH_LIMIT_YEARS, 'year', timeZone),
          );
    if (!taken)
        return failed(
            'no-available-time',
            `${entry.id} finds no available time within ${SEARCH_LIMIT_YEARS} years`,
        );
    return {
        scheduled: taken.map((interval) => slot(interval.start, interval.end)),
        problems: hasFrom
            ? lateProblem(state, entry, taken.at(-1).end, ownLatestEnd)
            : [],
    };
}

/**
 * Forward pass: per PlannedSlot its timing, keyed by PlannedSlot id, and its
 * placement against its own latest end.
 * @param {import('./state.js').State} state
 */
function scheduleForward(state) {
    const { order, members, blocked } = state.order();
    const problems = [];
    const changed = new Set();
    const timing = new Map();
    // Entries scheduled so far in this run; references to others are unusable.
    const placed = new Set();

    function resolve(entry, bound) {
        if (bound instanceof Temporal.Instant) return bound;
        const target = state.entry(bound.ref);
        if (!target) {
            problems.push({
                code: 'unknown-ref',
                message: `${entry.id} references unknown entry ${bound.ref}`,
                ids: [entry.id, bound.ref],
            });
            return undefined;
        }
        if (!placed.has(target)) return undefined;
        return resolveReference(target, bound);
    }

    function place(entry) {
        const scheduled = [];
        for (const planned of entry.planned) {
            const plannedTiming = {
                earliestStart: earliestStart(
                    planned.from.map((bound) => resolve(entry, bound)),
                ),
                ownLatestEnd: earliestOf(
                    planned.until.map((bound) => resolve(entry, bound)),
                ),
            };
            timing.set(planned.id, plannedTiming);
            const placement = placePlanned(
                state,
                entry,
                planned,
                plannedTiming,
                plannedTiming.ownLatestEnd,
            );
            scheduled.push(...placement.scheduled);
            problems.push(...placement.problems);
        }
        if (!sameScheduled(entry.scheduled, scheduled)) changed.add(entry.id);
        entry.scheduled = scheduled;
    }

    for (const entry of order) {
        place(entry);
        placed.add(entry);
    }
    if (members.length > 0) {
        problems.push({
            code: 'cycle',
            message: `circular references among ${members.map((e) => e.id).join(', ')}`,
            ids: members.map((e) => e.id),
        });
    }
    // Members use fixed bounds and placed references only: they are
    // placed before joining `placed`.
    for (const entry of members) place(entry);
    for (const entry of members) placed.add(entry);
    for (const entry of blocked) {
        place(entry);
        placed.add(entry);
    }
    return { changed, problems, timing };
}

/**
 * Recomputes `scheduled` of every entry from `planned`.
 * @param {import('./state.js').State} state
 * @returns {{ changed: Set<string>, problems: object[] }}
 */
export function schedule(state) {
    const { changed, problems } = scheduleForward(state);
    return { changed, problems };
}
