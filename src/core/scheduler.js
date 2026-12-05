import {
    Temporal,
    add,
    durationBetween,
    formatDuration,
    isExactDuration,
} from '../time/temporal_utils.js';
import { scheduledEnd, scheduledStart } from './state.js';

const SEARCH_LIMIT_YEARS = 10;

const sameScheduled = (a, b) =>
    a.length === b.length &&
    a.every(
        (scheduled, i) =>
            scheduled.planned === b[i].planned &&
            scheduled.start.equals(b[i].start) &&
            scheduled.end.equals(b[i].end),
    );

/**
 * Recomputes `scheduled` of every entry from `planned`, forward only.
 * @param {import('./state.js').State} state
 * @returns {{ changed: Set<string>, problems: object[] }}
 */
export function schedule(state) {
    const { order, members, blocked } = state.order();
    const problems = [];
    const changed = new Set();
    // Entries scheduled so far in this run; references to others are unusable.
    const placed = new Set();

    // Instant of a bound, or undefined when it cannot be resolved.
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
        return bound.at === 'start'
            ? scheduledStart(target)
            : scheduledEnd(target);
    }

    function place(entry) {
        const scheduled = [];
        for (const planned of entry.planned) {
            const starts = planned.from.map((b) => resolve(entry, b));
            const limits = planned.until.map((b) => resolve(entry, b));
            const usable = starts.filter(Boolean);
            if (usable.length === 0) {
                problems.push({
                    code: 'missing-start',
                    message: `${entry.id} has no usable from bound`,
                    ids: [entry.id],
                });
                continue;
            }
            const start = usable.reduce((a, b) =>
                Temporal.Instant.compare(a, b) >= 0 ? a : b,
            );
            if (planned.effort.sign <= 0) {
                problems.push({
                    code: 'non-positive-effort',
                    message: `${entry.id} needs a positive effort`,
                    ids: [entry.id],
                });
                continue;
            }
            if (!isExactDuration(planned.effort)) {
                problems.push({
                    code: 'non-exact-effort',
                    message: `${entry.id} has an effort in months or years`,
                    ids: [entry.id],
                });
                continue;
            }
            const searchLimit = add(
                start,
                SEARCH_LIMIT_YEARS,
                'year',
                state.timeZone,
            );
            const taken = state.availability.take(
                start,
                planned.effort,
                searchLimit,
            );
            if (!taken) {
                problems.push({
                    code: 'no-available-time',
                    message: `${entry.id} finds no available time within ${SEARCH_LIMIT_YEARS} years`,
                    ids: [entry.id],
                });
                continue;
            }
            for (const interval of taken)
                scheduled.push({ planned: planned.id, ...interval });
            const end = taken.at(-1).end;
            for (const limit of limits) {
                if (!limit || Temporal.Instant.compare(end, limit) <= 0)
                    continue;
                const excess = formatDuration(
                    durationBetween(limit, end, state.timeZone),
                );
                problems.push({
                    code: 'late',
                    message: `${entry.id} ends ${excess} after its until bound`,
                    ids: [entry.id],
                });
            }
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
    return { changed, problems };
}
