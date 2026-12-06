import { describeBound, scheduledEnd } from '../core/index.js';
import { Temporal, formatDuration } from '../time/temporal_utils.js';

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

const shortDuration = (duration) =>
    formatDuration(duration, { shortForm: true });

/** `+2d slack` for positive slack, else null. */
export function slackLabel(entry) {
    return entry.slack?.sign > 0
        ? `+${shortDuration(entry.slack)} slack`
        : null;
}

/** How long the entry ends after its latestEnd, or null when it does not. */
function overdueBy(entry) {
    const from = overdueFrom(entry);
    return from
        ? scheduledEnd(entry).since(from, { largestUnit: 'hour' })
        : null;
}

/** `1d late` for an entry ending after its latestEnd, else null. */
export function overdueLabel(entry) {
    const late = overdueBy(entry);
    return late ? `${shortDuration(late)} late` : null;
}

/** What sets the latestEnd: `until <bound>` or `for <dependent id>`, else null. */
export function latestEndLabel(entry, timeZone) {
    const setBy = entry.latestEndSetBy;
    if (setBy?.until) return `until ${describeBound(setBy.until, timeZone)}`;
    if (setBy?.dependent) return `for ${setBy.dependent}`;
    return null;
}

const nameOf = (entry) => entry.name ?? entry.id;

export function slackHint(entry) {
    return `${nameOf(entry)} can start up to ${shortDuration(entry.slack)} later without missing an until.`;
}

export function overdueHint(entry, timeZone) {
    const cause = latestEndLabel(entry, timeZone);
    return `${nameOf(entry)} ends ${shortDuration(overdueBy(entry))} after its latest end${cause ? ` (${cause})` : ''}: shorten it or move it earlier.`;
}
