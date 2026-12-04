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
    // Entries scheduled so far in this run; cyclic ones never join it.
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
    if (cyclic.length > 0) {
        problems.push({
            code: 'cycle',
            message: `circular references among ${cyclic.map((e) => e.id).join(', ')}`,
            ids: cyclic.map((e) => e.id),
        });
        for (const entry of cyclic) place(entry);
    }
    return { changed, problems };
}
