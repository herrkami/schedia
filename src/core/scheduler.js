import {
    Temporal,
    addDuration,
    durationBetween,
    formatDuration,
} from '../time/temporal_utils.js';
import { scheduledEnd, scheduledStart } from './state.js';

const sameSlots = (a, b) =>
    a.length === b.length &&
    a.every(
        (slot, i) =>
            slot.planned === b[i].planned &&
            slot.start.equals(b[i].start) &&
            slot.end.equals(b[i].end),
    );

/**
 * Recomputes `scheduled` of every entry from `planned`, forward only.
 * @param {import('./state.js').State} state
 * @returns {{ changed: Set<string>, problems: object[] }}
 */
export function schedule(state) {
    const { order, cyclic } = state.order();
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
        const slots = [];
        for (const slot of entry.planned) {
            const starts = slot.from.map((b) => resolve(entry, b));
            const limits = slot.until.map((b) => resolve(entry, b));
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
            const end = addDuration(start, slot.effort, state.timeZone);
            slots.push({ planned: slot.id, start, end });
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
        if (!sameSlots(entry.scheduled, slots)) changed.add(entry.id);
        entry.scheduled = slots;
    }

    for (const entry of order) {
        place(entry);
        placed.add(entry);
    }
    const { members, blocked } = splitCyclic(state, cyclic);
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

/**
 * Splits the unordered entries into those in or between cycles (`members`)
 * and entries merely depending on them (`blocked`, in dependency order).
 */
function splitCyclic(state, cyclic) {
    const remaining = new Set(cyclic);
    const pruned = [];
    for (let again = true; again;) {
        again = false;
        for (const entry of [...remaining]) {
            if (state.dependents(entry.id).some((d) => remaining.has(d)))
                continue;
            remaining.delete(entry);
            pruned.push(entry);
            again = true;
        }
    }
    return { members: [...remaining], blocked: pruned.reverse() };
}
