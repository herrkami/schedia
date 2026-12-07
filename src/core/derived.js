import {
    Temporal,
    durationNanoseconds,
    exactDuration,
    nanosecondsBetween,
    nanosecondsToDuration,
} from '../time/temporal_utils.js';
import { isFixed, isUsableGap, scheduledInstant } from './limits.js';
import { earliestAllowedStart, missedEndLatest } from './schedule_entry.js';
import { effortSplit } from './progress.js';
import { earliestOf } from './propagators.js';
import { plannedSpan, scheduledStart } from './scheduled.js';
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
 * The earliest allowed start and latest allowed end, each with the limit
 * that sets it, from the limits the Scheduler resolved last
 * (`resolvedLimits`); null per missing side. Null for groups and before the
 * first schedule.
 * @returns {{
 *   earliestAllowedStart: { instant: Temporal.Instant, limit: object } | null,
 *   latestAllowedEnd: { instant: Temporal.Instant, limit: object } | null,
 * } | null}
 */
export function allowedEdgesOf(state, entry) {
    const { resolvedLimits } = entry;
    if (
        entry.kind === 'group' ||
        entry.planned.length === 0 ||
        resolvedLimits?.length !== entry.planned.length
    )
        return null;
    const plannedLimits = entry.planned.map((planned, index) => ({
        planned,
        limits: resolvedLimits[index],
    }));
    const { endLatest, setBy } = resolvedLimits.at(-1);
    return {
        earliestAllowedStart:
            earliestAllowedStart(state, entry, plannedLimits) ?? null,
        latestAllowedEnd: endLatest
            ? { instant: endLatest, limit: setBy.endLatest }
            : null,
    };
}

const leastOf = (durations) =>
    durations.reduce(
        (least, next) =>
            !least ||
            durationNanoseconds(exactDuration(next)) <
                durationNanoseconds(exactDuration(least))
                ? next
                : least,
        null,
    );

const EDGES = ['start', 'end'];

/**
 * From the scheduled `edges` of each PlannedSlot of `entry` to each of their
 * `latest` limits `isCounted` keeps, resolved against the scheduled edges.
 */
function distancesToLatest(state, entry, edges, isCounted) {
    return entry.planned.flatMap((planned) => {
        const span = plannedSpan(entry, planned.id);
        if (!span) return [];
        return edges.flatMap((edge) =>
            planned[edge].latest.filter(isCounted).flatMap((limit) => {
                const instant = scheduledInstant(limit, state);
                return instant
                    ? [distance(state, entry, span[edge], instant)]
                    : [];
            }),
        );
    });
}

/** The edges of `dependent` with a usable `earliest` anchor on `edges` of `ref`. */
const edgesAnchoredTo = (state, dependent, ref, edges) =>
    EDGES.filter((edge) =>
        dependent.planned.some((planned) =>
            planned[edge].earliest.some(
                (limit) =>
                    !isFixed(limit) &&
                    limit.ref === ref &&
                    edges.has(limit.edge) &&
                    isUsableGap(limit, state),
            ),
        ),
    );

/**
 * The edges a later move of `entry` pushes through `earliest` anchors,
 * transitively, per entry: a task or milestone moves whole, a group only
 * its pushed edges.
 * @returns {Map<object, Set<'start' | 'end'>>}
 */
function pushedEdgesOf(state, entry) {
    const pushed = new Map([[entry, new Set(EDGES)]]);
    const pushers = [entry];
    while (pushers.length > 0) {
        const pusher = pushers.pop();
        for (const dependent of state.dependents(pusher.id)) {
            const anchored = edgesAnchoredTo(
                state,
                dependent,
                pusher.id,
                pushed.get(pusher),
            );
            if (anchored.length === 0) continue;
            const edges = pushed.get(dependent) ?? new Set();
            const moved = dependent.kind === 'group' ? anchored : EDGES;
            if (moved.every((edge) => edges.has(edge))) continue;
            for (const edge of moved) edges.add(edge);
            pushed.set(dependent, edges);
            pushers.push(dependent);
        }
    }
    return pushed;
}

/**
 * Slack before and slack after, an estimate (drag-stops spec, "Slack for
 * display"). `after`: the least distance over the edges the entry pushes,
 * its own included, to their `latest` limits; anchors on pushed edges move
 * along and don't count. `before`: the least of the distance from the
 * earliest allowed start and the distances of other entries to their
 * `latest` anchors on this entry. Null per side without either; null for
 * groups and unscheduled entries.
 * @returns {{ before: Temporal.Duration | null, after: Temporal.Duration | null } | null}
 */
export function slackOf(state, entry) {
    if (entry.kind === 'group' || entry.scheduled.length === 0) return null;
    const allowedStart = allowedEdgesOf(state, entry)?.earliestAllowedStart;
    const anchoredToEntry = (limit) =>
        !isFixed(limit) && limit.ref === entry.id;
    const before = [
        ...(allowedStart
            ? [
                  distance(
                      state,
                      entry,
                      allowedStart.instant,
                      scheduledStart(entry),
                  ),
              ]
            : []),
        ...state
            .dependents(entry.id)
            .filter((dependent) => dependent !== entry)
            .flatMap((dependent) =>
                distancesToLatest(state, dependent, EDGES, anchoredToEntry),
            ),
    ];
    const pushed = pushedEdgesOf(state, entry);
    const movesAlong = (limit) =>
        !isFixed(limit) && pushed.get(state.entry(limit.ref))?.has(limit.edge);
    const after = [...pushed].flatMap(([pushedEntry, edges]) =>
        distancesToLatest(
            state,
            pushedEntry,
            [...edges],
            (limit) => !movesAlong(limit),
        ),
    );
    return { before: leastOf(before), after: leastOf(after) };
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
