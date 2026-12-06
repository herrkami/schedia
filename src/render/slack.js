import { describeLimit, scheduledEnd } from '../core/index.js';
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

/**
 * What sets the latestEnd, by entry names: `by 2d after end of Draft` or
 * `for Review`, else null.
 * @param {(id: string) => string} nameOf entry id to name
 */
export function latestEndLabel(entry, timeZone, nameOf) {
    const setBy = entry.latestEndSetBy;
    if (setBy?.limit)
        return `by ${describeLimit(setBy.limit, timeZone, nameOf)}`;
    if (setBy?.dependent) return `for ${nameOf(setBy.dependent)}`;
    return null;
}

/**
 * The entry edge that sets the latestEnd, for a link to it: the anchored
 * edge of an `end.latest` anchor, the start of a limiting dependent; null
 * for a fixed limit or none.
 * @returns {{ id: string, edge: 'start' | 'end' } | null}
 */
export function latestEndCause(entry) {
    const setBy = entry.latestEndSetBy;
    if (setBy?.limit?.ref)
        return { id: setBy.limit.ref, edge: setBy.limit.edge };
    if (setBy?.dependent) return { id: setBy.dependent, edge: 'start' };
    return null;
}

const displayName = (entry) => entry.name || entry.id;

/** Entry id to its name, for labels; the id when it has none. */
export const entryNames = (state) => (id) => {
    const entry = state.entry(id);
    return entry ? displayName(entry) : id;
};

export function slackHint(entry) {
    return `${displayName(entry)} can start up to ${shortDuration(entry.slack)} later without missing a latest end.`;
}

export function overdueHint(entry, timeZone, nameOf) {
    const cause = latestEndLabel(entry, timeZone, nameOf);
    return `${displayName(entry)} ends ${shortDuration(overdueBy(entry))} after its latest end${cause ? ` (${cause})` : ''}: shorten it or move it earlier.`;
}
