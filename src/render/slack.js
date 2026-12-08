import { describeLimit, scheduledEnd, scheduledStart } from '../core/index.js';
import { Temporal, formatDuration } from '../time/temporal_utils.js';

const endLatestOf = (entry) => entry.window?.end.latest ?? null;

const elapsed = (instant, duration, direction) =>
    direction > 0 ? instant.add(duration) : instant.subtract(duration);

/**
 * The slack lines of an entry, as x ranges: before the bar leftwards, after
 * it rightwards, each from the outer end of the offset bar on that side (`offsetEnds`
 * in x, null for none) or the bar edge, by the length the slack covers from
 * that edge. A side without positive slack has no line.
 * @param {{ before: Temporal.Duration | null, after: Temporal.Duration | null } | null} slack
 * @param {{ start: number | null, end: number | null }} offsetEnds
 * @param shift moves an instant by a Duration in the direction ±1, as
 *   `shiftInAvailableTime` does; elapsed time by default
 * @returns {{ before?: { x1: number, x2: number }, after?: { x1: number, x2: number } }}
 */
export function slackLines(entry, slack, offsetEnds, toX, shift = elapsed) {
    const lines = {};
    const sides = [
        ['before', scheduledStart(entry), offsetEnds.start, -1],
        ['after', scheduledEnd(entry), offsetEnds.end, 1],
    ];
    for (const [side, edge, offsetEnd, direction] of sides) {
        const duration = slack?.[side];
        if (!edge || !duration || duration.sign <= 0) continue;
        const length = Math.abs(
            toX(shift(edge, duration, direction)) - toX(edge),
        );
        if (length <= 0) continue;
        const from = offsetEnd ?? toX(edge);
        lines[side] =
            direction > 0
                ? { x1: from, x2: from + length }
                : { x1: from - length, x2: from };
    }
    return lines;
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

/** `2d`, the label of a slack line. */
export const slackLabel = shortDuration;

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
 * edge of an own dependency, the edge of another entry; null for a fixed limit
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

const slackText = (duration) =>
    duration?.sign > 0 ? shortDuration(duration) : '0d';

/** @param {{ before: Temporal.Duration | null, after: Temporal.Duration | null } | null} slack */
export function slackHint(entry, slack) {
    return `${displayName(entry)} has ${slackText(slack?.before)} slack before and ${slackText(slack?.after)} slack after.`;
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
