import {
    Temporal,
    durationNanoseconds,
    exactDuration,
    nanosecondsBetween,
    nanosecondsToDuration,
} from '../time/temporal_utils.js';
import { isFixed, isUsableOffset, scheduledInstant } from './limits.js';
import { earliestAllowedStart, missedEndLatest } from './schedule_entry.js';
import { effortSplit } from './progress.js';
import { earliestOf } from './propagators.js';
import { plannedSpan, scheduledStart } from './scheduled.js';
import { nowOf } from './state.js';

/**
 * Available time from `from` to `to`, elapsed time for a milestone; negative
 * when `to` lies before `from`.
 */
export function timeBetween(state, entry, from, to) {
    if (entry.kind !== 'task')
        return nanosecondsToDuration(nanosecondsBetween(from, to));
    if (Temporal.Instant.compare(from, to) <= 0)
        return state.availability.measure(from, to);
    return state.availability.measure(to, from).negated();
}

/**
 * The earliest allowed start and latest allowed end, each with the limit
 * that sets it, from the limits the Scheduler resolved last
 * (`resolvedLimits`) and the entry's current PlannedSlots, so an edited
 * effort counts; `limit` is null where another entry's edge sets the latest
 * end. Null per missing side; null for groups and before the first schedule.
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
    const { endLatest, setBy } = resolvedLimits.at(-1);
    const plannedLimits = entry.planned.map((planned, index) => ({
        planned,
        limits: resolvedLimits[index],
    }));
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

const EDGE_NAMES = ['start', 'end'];

/**
 * From the scheduled `edges` of each PlannedSlot of `holder` to each of their
 * `latest` limits `isCounted` keeps, resolved against the scheduled edges,
 * measured for `measured` (see `timeBetween`), with the limit and its edge.
 * @returns {{ distance: Temporal.Duration, id: string, edge: 'start' | 'end', limit: object }[]}
 */
function distancesToLatest(state, measured, holder, edges, isCounted) {
    return holder.planned.flatMap((planned) => {
        const span = plannedSpan(holder, planned.id);
        if (!span) return [];
        return edges.flatMap((edge) =>
            planned[edge].latest.filter(isCounted).flatMap((limit) => {
                const instant = scheduledInstant(limit, state);
                if (!instant) return [];
                const distance = timeBetween(
                    state,
                    measured,
                    span[edge],
                    instant,
                );
                return [{ distance, id: holder.id, edge, limit }];
            }),
        );
    });
}

const distancesOf = (found) => found.map(({ distance }) => distance);

/** The edges of `dependent` with a usable `earliest` dependency on `edges` of `ref`. */
const edgesAnchoredTo = (state, dependent, ref, edges) =>
    EDGE_NAMES.filter((edge) =>
        dependent.planned.some((planned) =>
            planned[edge].earliest.some(
                (limit) =>
                    !isFixed(limit) &&
                    limit.ref === ref &&
                    edges.has(limit.edge) &&
                    isUsableOffset(limit, state),
            ),
        ),
    );

/**
 * The edges that move along with `entry` through `earliest` dependencies,
 * transitively, by entry id: a task or milestone moves whole, a group only
 * its anchored edges.
 * @returns {Map<string, Set<'start' | 'end'>>}
 */
function edgesMovingWith(state, entry) {
    const moving = new Map([[entry.id, new Set(EDGE_NAMES)]]);
    const pushers = [entry.id];
    while (pushers.length > 0) {
        const pusher = pushers.pop();
        for (const dependent of state.dependents(pusher)) {
            const anchored = edgesAnchoredTo(
                state,
                dependent,
                pusher,
                moving.get(pusher),
            );
            if (anchored.length === 0) continue;
            const edges = moving.get(dependent.id) ?? new Set();
            const moved = dependent.kind === 'group' ? anchored : EDGE_NAMES;
            if (moved.every((edge) => edges.has(edge))) continue;
            for (const edge of moved) edges.add(edge);
            moving.set(dependent.id, edges);
            pushers.push(dependent.id);
        }
    }
    return moving;
}

/**
 * Slack before and slack after, an estimate (drag-stops spec, "Slack for
 * display"), with every distance in the entry's own available time (elapsed
 * time for a milestone). The edges moving with the entry are its own and
 * those its `earliest` dependencies push; `latest` dependencies held and targeted by
 * moving edges move along and don't count. `after`: the least distance from
 * a moving edge to its `latest` limits. `before`: the least of the distance
 * from the earliest allowed start and the distances of edges not moving to
 * their `latest` dependencies on moving edges. Null per side without either;
 * null for groups and unscheduled entries.
 * @returns {{ before: Temporal.Duration | null, after: Temporal.Duration | null } | null}
 */
export function slackOf(state, entry) {
    if (entry.kind === 'group' || entry.scheduled.length === 0) return null;
    const moving = edgesMovingWith(state, entry);
    const onMovingEdge = onEdgeIn(moving);
    const holdersOnMoving = [...moving.keys()].flatMap((id) =>
        state.dependents(id),
    );
    const allowedStart = allowedEdgesOf(state, entry)?.earliestAllowedStart;
    const before = [
        ...(allowedStart
            ? [
                  timeBetween(
                      state,
                      entry,
                      allowedStart.instant,
                      scheduledStart(entry),
                  ),
              ]
            : []),
        ...[...new Set(holdersOnMoving)].flatMap((holder) =>
            distancesOf(
                distancesToLatest(
                    state,
                    entry,
                    holder,
                    EDGE_NAMES.filter(
                        (edge) => !moving.get(holder.id)?.has(edge),
                    ),
                    onMovingEdge,
                ),
            ),
        ),
    ];
    const after = distancesOf(latestAfter(state, entry, moving));
    return { before: leastOf(before), after: leastOf(after) };
}

/** Whether a limit is a dependency on an edge in `moving` (see `edgesMovingWith`). */
const onEdgeIn = (moving) => (limit) =>
    !isFixed(limit) && moving.get(limit.ref)?.has(limit.edge);

/** The `latest` limits of the edges in `moving` that set slack after, with their distances (see `distancesToLatest`). */
function latestAfter(state, entry, moving) {
    const onMovingEdge = onEdgeIn(moving);
    return [...moving].flatMap(([id, edges]) =>
        distancesToLatest(
            state,
            entry,
            state.entry(id),
            [...edges],
            (limit) => !onMovingEdge(limit),
        ),
    );
}

/**
 * The `latest` limits that leave the entry no slack after (see `slackOf`):
 * its own or those of the entries it pushes, each as `{ id, edge, limit }`
 * with the entry and edge that hold it. Empty for groups and unscheduled
 * entries.
 */
export function criticalLimitsOf(state, entry) {
    if (entry.kind === 'group' || entry.scheduled.length === 0) return [];
    return latestAfter(state, entry, edgesMovingWith(state, entry))
        .filter(({ distance }) => distance.sign <= 0)
        .map(({ id, edge, limit }) => ({ id, edge, limit }));
}

/**
 * The earliest own end `latest` limit the scheduled end misses, dropped
 * conflict dependencies included and dependencies that gave way under
 * `conflicts` `'flag'` left out, resolved against the scheduled edges.
 * @returns {{ instant: Temporal.Instant, limit: object } | null}
 */
export function missedLatestOf(state, entry) {
    return missedEndLatest(entry, (limit) =>
        state.givenWay?.has(limit) ? undefined : scheduledInstant(limit, state),
    );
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
