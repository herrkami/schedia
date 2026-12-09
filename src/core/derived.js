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

const nanosecondsOf = (duration) =>
    durationNanoseconds(exactDuration(duration));

const lesser = (a, b) => (a === null || (b !== null && b < a) ? b : a);

const nodeKey = (id, edge) => `${id}.${edge}`;

/**
 * The edges a push on `edge` of `entry` moves: a task or milestone moves
 * whole, a group only that edge.
 */
const movedBy = (entry, edge) => (entry.kind === 'group' ? [edge] : EDGE_NAMES);

/**
 * What moves when `entry` moves later, its total slack (drag-stops spec,
 * "Slack for display", an estimate): the edges it pushes through usable
 * `earliest` dependencies that have not given way, transitively, as nodes
 * `<id>.<edge>`, every distance in nanoseconds of `entry`'s time (see
 * `timeBetween`).
 * - `moving`: by entry id, its pushed edges.
 * - `pushes`: each such dependency `limit`, from the anchored node to the
 *   limited edge's `targets`, with its `slack`: from where it puts the edge
 *   to where the edge is scheduled, at least zero (a placement gives way
 *   too).
 * - `after`: by node, how far `entry` moves before the node moves.
 * - `latest`: the `latest` limits of the nodes that count, with their
 *   `distance` from the scheduled edge; those on moving edges move along and
 *   don't count.
 * - `toLatest`: by node, the least distance on to a counted `latest` limit
 *   once the node moves, through the pushes; null without one.
 */
function pushesOf(state, entry) {
    const moving = new Map([[entry.id, new Set(EDGE_NAMES)]]);
    const pushes = [];
    const pushers = [entry.id];
    while (pushers.length > 0) {
        const pusher = pushers.pop();
        const pushed = moving.get(pusher);
        for (const dependent of state.dependents(pusher)) {
            for (const planned of dependent.planned) {
                const span = plannedSpan(dependent, planned.id);
                for (const edge of EDGE_NAMES) {
                    for (const limit of planned[edge].earliest) {
                        if (
                            isFixed(limit) ||
                            limit.ref !== pusher ||
                            !pushed.has(limit.edge) ||
                            !isUsableOffset(limit, state) ||
                            state.givenWay?.has(limit)
                        )
                            continue;
                        const instant = scheduledInstant(limit, state);
                        if (!span || !instant) continue;
                        const slack = nanosecondsOf(
                            timeBetween(state, entry, instant, span[edge]),
                        );
                        const targets = movedBy(dependent, edge);
                        pushes.push({
                            limit,
                            from: nodeKey(pusher, limit.edge),
                            targets: targets.map((each) =>
                                nodeKey(dependent.id, each),
                            ),
                            slack: slack > 0n ? slack : 0n,
                        });
                        const edges = moving.get(dependent.id) ?? new Set();
                        if (targets.every((each) => edges.has(each))) continue;
                        for (const each of targets) edges.add(each);
                        moving.set(dependent.id, edges);
                        pushers.push(dependent.id);
                    }
                }
            }
        }
    }
    const onMovingEdge = onEdgeIn(moving);
    const latest = [...moving].flatMap(([id, edges]) =>
        distancesToLatest(
            state,
            entry,
            state.entry(id),
            [...edges],
            (limit) => !onMovingEdge(limit),
        ).map((found) => ({
            ...found,
            node: nodeKey(found.id, found.edge),
            distance: nanosecondsOf(found.distance),
        })),
    );
    const after = new Map(
        EDGE_NAMES.map((edge) => [nodeKey(entry.id, edge), 0n]),
    );
    const toLatest = new Map();
    for (const { node, distance } of latest)
        toLatest.set(node, lesser(toLatest.get(node) ?? null, distance));
    // Relaxed until stable; the graphs are small and the weights not negative.
    for (let changed = true; changed;) {
        changed = false;
        for (const { from, targets, slack } of pushes) {
            const reached = after.get(from);
            if (reached !== undefined) {
                for (const target of targets) {
                    const known = after.get(target);
                    if (known === undefined || reached + slack < known) {
                        after.set(target, reached + slack);
                        changed = true;
                    }
                }
            }
            const onward = targets
                .map((target) => toLatest.get(target) ?? null)
                .reduce(lesser, null);
            if (onward === null) continue;
            const known = toLatest.get(from) ?? null;
            if (known === null || slack + onward < known) {
                toLatest.set(from, slack + onward);
                changed = true;
            }
        }
    }
    return { moving, pushes, after, latest, toLatest };
}

/** Whether a limit is a dependency on an edge in `moving` (see `pushesOf`). */
const onEdgeIn = (moving) => (limit) =>
    !isFixed(limit) && moving.get(limit.ref)?.has(limit.edge);

/**
 * Slack before and slack after, an estimate (drag-stops spec, "Slack for
 * display"), with every distance in the entry's own available time (elapsed
 * time for a milestone). `after`: the entry's total slack, the least
 * distance from its edges through the dependencies it pushes, their slack
 * included, to a `latest` limit (see `pushesOf`). `before`: the least of the
 * distance from the earliest allowed start and the distances of edges not
 * pushed to their `latest` dependencies on pushed edges (followers count as
 * moving back with the entry). Null per side without either; null for groups
 * and unscheduled entries.
 * @returns {{ before: Temporal.Duration | null, after: Temporal.Duration | null } | null}
 */
export function slackOf(state, entry) {
    if (entry.kind === 'group' || entry.scheduled.length === 0) return null;
    const { moving, toLatest } = pushesOf(state, entry);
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
            distancesToLatest(
                state,
                entry,
                holder,
                EDGE_NAMES.filter((edge) => !moving.get(holder.id)?.has(edge)),
                onMovingEdge,
            ).map(({ distance }) => distance),
        ),
    ];
    const after = EDGE_NAMES.map(
        (edge) => toLatest.get(nodeKey(entry.id, edge)) ?? null,
    ).reduce(lesser, null);
    return {
        before: leastOf(before),
        after: after === null ? null : nanosecondsToDuration(after),
    };
}

/**
 * The `latest` limits that leave the entry no slack after (see `slackOf`):
 * its own or those of the entries it pushes, reached through the pushes with
 * the least slack, each as `{ id, edge, limit }` with the entry and edge
 * that hold it. Empty for groups and unscheduled entries.
 */
export function criticalLimitsOf(state, entry) {
    if (entry.kind === 'group' || entry.scheduled.length === 0) return [];
    const { after, latest } = pushesOf(state, entry);
    return latest
        .filter(({ node, distance }) => after.get(node) + distance <= 0n)
        .map(({ id, edge, limit }) => ({ id, edge, limit }));
}

/**
 * The `earliest` dependencies on the entry's critical path: those it pushes
 * through on a way to a `latest` limit with no slack in total (see
 * `slackOf`). Empty for groups and unscheduled entries.
 * @returns {Set<object>} the dependencies' limits
 */
export function criticalDependenciesOf(state, entry) {
    if (entry.kind === 'group' || entry.scheduled.length === 0)
        return new Set();
    const { pushes, after, toLatest } = pushesOf(state, entry);
    return new Set(
        pushes
            .filter(({ from, targets, slack }) => {
                const onward = targets
                    .map((target) => toLatest.get(target) ?? null)
                    .reduce(lesser, null);
                return (
                    onward !== null && after.get(from) + slack + onward <= 0n
                );
            })
            .map(({ limit }) => limit),
    );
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
