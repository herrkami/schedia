import { describeLimit, scheduledEnd } from '../core/index.js';
import { Temporal, formatDuration } from '../time/temporal_utils.js';

const endLatestOf = (entry) => entry.window?.end.latest ?? null;

/**
 * From the entry's end to its window's latest end, or null unless the
 * `later` slack is positive.
 * @param {Temporal.Duration | null} later
 */
export function slackLine(entry, later, toX) {
    const latest = endLatestOf(entry);
    const end = scheduledEnd(entry);
    if (!later || later.sign <= 0 || !latest || !end) return null;
    if (Temporal.Instant.compare(latest, end) <= 0) return null;
    return { x1: toX(end), x2: toX(latest) };
}

/** @param {Temporal.Duration | null} later */
export function isCritical(later) {
    return later != null && later.sign <= 0;
}

/** The window's latest end when the last ScheduledSlot ends after it, else null. */
export function overdueFrom(entry) {
    const end = scheduledEnd(entry);
    const latest = endLatestOf(entry);
    if (!end || !latest) return null;
    return Temporal.Instant.compare(end, latest) > 0 ? latest : null;
}

const shortDuration = (duration) =>
    formatDuration(duration, { shortForm: true });

/** `+2d slack` for positive `later` slack, else null. */
export function slackLabel(later) {
    return later?.sign > 0 ? `+${shortDuration(later)} slack` : null;
}

/** How long the entry ends after its latest end, or null when it does not. */
function overdueBy(entry) {
    const from = overdueFrom(entry);
    return from
        ? scheduledEnd(entry).since(from, { largestUnit: 'hour' })
        : null;
}

/** `1d late` for an entry ending after its latest end, else null. */
export function overdueLabel(entry) {
    const late = overdueBy(entry);
    return late ? `${shortDuration(late)} late` : null;
}

/**
 * What sets the window's latest end, by entry names: `by 2d after end of
 * Draft` or `for Review`, else null.
 * @param {(id: string) => string} nameOf entry id to name
 */
export function endLatestLabel(entry, timeZone, nameOf) {
    const cause = entry.window?.end.latestCause;
    if (cause?.limit)
        return `by ${describeLimit(cause.limit, timeZone, nameOf)}`;
    if (cause?.id) return `for ${nameOf(cause.id)}`;
    return null;
}

/**
 * The entry edge that sets the window's latest end, for a link to it: the
 * anchored edge of an own anchor, the edge of another entry; null for a
 * fixed limit or none.
 * @returns {{ id: string, edge: 'start' | 'end' } | null}
 */
export function endLatestCause(entry) {
    const cause = entry.window?.end.latestCause;
    if (cause?.limit?.ref)
        return { id: cause.limit.ref, edge: cause.limit.edge };
    if (cause?.id) return { id: cause.id, edge: cause.edge };
    return null;
}

const displayName = (entry) => entry.name || entry.id;

/** Entry id to its name, for labels; the id when it has none. */
export const entryNames = (state) => (id) => {
    const entry = state.entry(id);
    return entry ? displayName(entry) : id;
};

/** @param {Temporal.Duration} later */
export function slackHint(entry, later) {
    return `${displayName(entry)} can start up to ${shortDuration(later)} later without missing a latest end.`;
}

export function overdueHint(entry, timeZone, nameOf) {
    const cause = endLatestLabel(entry, timeZone, nameOf);
    return `${displayName(entry)} ends ${shortDuration(overdueBy(entry))} after its latest end${cause ? ` (${cause})` : ''}: shorten it or move it earlier.`;
}
