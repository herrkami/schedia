import {
    Temporal,
    durationNanoseconds,
    exactDuration,
    nanosecondsBetween,
    nanosecondsToDuration,
} from '../time/temporal_utils.js';
import { scheduledInstant } from './limits.js';
import { missedEndLatest } from './schedule_entry.js';
import { effortSplit } from './progress.js';
import { earliestOf } from './propagators.js';
import { scheduledEnd, scheduledStart } from './scheduled.js';
import { nowOf } from './state.js';

/**
 * Available time from `from` to `to`, elapsed time for a milestone; negative
 * when `to` lies before `from`.
 */
function distance(state, entry, from, to) {
    if (entry.kind !== 'task')
        return nanosecondsToDuration(nanosecondsBetween(from, to));
    if (Temporal.Instant.compare(from, to) <= 0)
        return state.availability.measure(from, to);
    return state.availability.measure(to, from).negated();
}

/**
 * How far an entry can move inside its window: `earlier` from the window's
 * earliest start to the scheduled start, `later` from the scheduled end to
 * the window's latest end; null for a missing window side. Null for groups
 * and entries without a window or scheduled time.
 * @returns {{ earlier: Temporal.Duration | null, later: Temporal.Duration | null } | null}
 */
export function slackOf(state, entry) {
    const { window } = entry;
    if (entry.kind === 'group' || !window || entry.scheduled.length === 0)
        return null;
    const { start, end } = window;
    return {
        earlier: start.earliest
            ? distance(state, entry, start.earliest, scheduledStart(entry))
            : null,
        later: end.latest
            ? distance(state, entry, scheduledEnd(entry), end.latest)
            : null,
    };
}

/**
 * The earliest own end `latest` limit the scheduled end misses, dropped
 * conflict anchors included, resolved against the scheduled edges.
 * @returns {{ instant: Temporal.Instant, limit: object } | null}
 */
export function missedLatestOf(state, entry) {
    return missedEndLatest(entry, (limit) => scheduledInstant(limit, state));
}

/**
 * Remaining effort scheduled before `now`: per PlannedSlot, its ScheduledSlots
 * before now beyond its done effort.
 * @returns {Temporal.Duration | null} null for none
 */
export function overdueEffortOf(state, entry, now = nowOf(state)) {
    if (entry.kind !== 'task') return null;
    const split = effortSplit(entry);
    let overdue = 0n;
    for (const planned of entry.planned) {
        let beforeNow = 0n;
        for (const slot of entry.scheduled) {
            if (slot.planned !== planned.id) continue;
            if (Temporal.Instant.compare(slot.start, now) >= 0) continue;
            beforeNow += nanosecondsBetween(
                slot.start,
                earliestOf([slot.end, now]),
            );
        }
        const done = durationNanoseconds(
            exactDuration(split.get(planned.id).done),
        );
        if (beforeNow > done) overdue += beforeNow - done;
    }
    return overdue > 0n ? nanosecondsToDuration(overdue) : null;
}
