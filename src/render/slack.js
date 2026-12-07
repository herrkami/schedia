import { describeLimit, scheduledEnd } from '../core/index.js';
import { Temporal, formatDuration } from '../time/temporal_utils.js';

const endLatestOf = (entry) => entry.window?.end.latest ?? null;

/**
 * From the entry's end to its window's latest end, or null unless slack
 * `after` is positive.
 * @param {Temporal.Duration | null} after
 */
export function slackLine(entry, after, toX) {
    const latest = endLatestOf(entry);
    const end = scheduledEnd(entry);
    if (!after || after.sign <= 0 || !latest || !end) return null;
    if (Temporal.Instant.compare(latest, end) <= 0) return null;
    return { x1: toX(end), x2: toX(latest) };
}

/** @param {Temporal.Duration | null} after */
export function isCritical(after) {
    return after != null && after.sign <= 0;
}

/**
 * Where the entry becomes late: the earliest of its window's latest end
 * and the own end `latest` limit it misses, when its last ScheduledSlot ends
 * after it; `cause` is as in the window's `latestCause`. Null when not late.
 * @param {{ instant: Temporal.Instant, limit: object } | null} missed the
 *   entry's `missedLatestOf`
 * @returns {{ from: Temporal.Instant, cause: object | null } | null}
 */
export function lateOf(entry, missed) {
    const end = scheduledEnd(entry);
    if (!end) return null;
    const latest = endLatestOf(entry);
    const candidates = [];
    if (latest && Temporal.Instant.compare(end, latest) > 0)
        candidates.push({ from: latest, cause: entry.window.end.latestCause });
    if (missed) candidates.push({ from: missed.instant, cause: missed });
    return (
        candidates.sort((a, b) =>
            Temporal.Instant.compare(a.from, b.from),
        )[0] ?? null
    );
}

export const shortDuration = (duration) =>
    formatDuration(duration, { shortForm: true });

/** `+2d slack` for positive slack `after`, else null. */
export function slackLabel(after) {
    return after?.sign > 0 ? `+${shortDuration(after)} slack` : null;
}

/** How long the entry ends after `from`. */
const lateBy = (entry, from) =>
    scheduledEnd(entry).since(from, { largestUnit: 'hour' });

/**
 * `1d late` for an entry ending after its latest end, else null.
 * @param late the entry's `lateOf`
 */
export function lateLabel(entry, late) {
    return late ? `${shortDuration(lateBy(entry, late.from))} late` : null;
}

/**
 * What sets the late mark, by entry names: `by 2d after end of Draft` or
 * `for Review`, else null.
 * @param {(id: string) => string} nameOf entry id to name
 */
export function lateLimitLabel(cause, timeZone, nameOf) {
    if (cause?.limit)
        return `by ${describeLimit(cause.limit, timeZone, nameOf)}`;
    if (cause?.id) return `for ${nameOf(cause.id)}`;
    return null;
}

/**
 * The entry edge that sets the late mark, for a link to it: the anchored
 * edge of an own anchor, the edge of another entry; null for a fixed limit
 * or none.
 * @returns {{ id: string, edge: 'start' | 'end' } | null}
 */
export function lateLimitEdge(cause) {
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

/** @param {Temporal.Duration} after */
export function slackHint(entry, after) {
    return `${displayName(entry)} can start up to ${shortDuration(after)} later without missing a latest end.`;
}

/** @param late the entry's `lateOf` */
export function lateHint(entry, late, timeZone, nameOf) {
    if (!late) return null;
    const { from, cause } = late;
    const limit = lateLimitLabel(cause, timeZone, nameOf);
    return `${displayName(entry)} ends ${shortDuration(lateBy(entry, from))} after its latest end${limit ? ` (${limit})` : ''}: shorten it or move it earlier.`;
}

/** `2d overdue` for the remaining effort scheduled before now. */
export const overdueEffortLabel = (duration) =>
    `${shortDuration(duration)} overdue`;

export function overdueEffortHint(entry, duration) {
    return `${displayName(entry)} has ${shortDuration(duration)} of remaining effort before now: record progress or move it later.`;
}
