import { scheduledEnd } from '../core/index.js';
import { Temporal } from '../time/temporal_utils.js';

/** From the entry's end to its latestEnd, or null unless slack is positive. */
export function slackLine(entry, toX) {
    const { slack, latestEnd } = entry;
    const end = scheduledEnd(entry);
    if (!slack || slack.sign <= 0 || !latestEnd || !end) return null;
    if (Temporal.Instant.compare(latestEnd, end) <= 0) return null;
    return { x1: toX(end), x2: toX(latestEnd) };
}

export function isCritical(entry) {
    return entry.slack != null && entry.slack.sign <= 0;
}

/** How far the entry ends after its latestEnd, or null when it is not late. */
export function lateness(entry) {
    return entry.slack?.sign < 0 ? entry.slack.negated() : null;
}

/** The entry's latestEnd when its last ScheduledSlot ends after it, else null. */
export function overdueFrom(entry) {
    const end = scheduledEnd(entry);
    const { latestEnd } = entry;
    if (!end || !latestEnd) return null;
    return Temporal.Instant.compare(end, latestEnd) > 0 ? latestEnd : null;
}
