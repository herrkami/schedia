import {
    Temporal,
    durationNanoseconds,
    exactDuration,
    formatEffort,
    isExactDuration,
    nanosecondsToDuration,
} from '../time/temporal_utils.js';
import { missedLatestOf, overdueEffortOf } from './derived.js';
import {
    dependenciesOf,
    dependencyLimitsOf,
    describeLimit,
    isFixed,
    scheduledInstant,
    shiftByOffset,
} from './limits.js';
import { earliestResolved, latestResolved } from './propagators.js';
import { lateProblems, scheduleEntry } from './schedule_entry.js';
import { computeWindows } from './windows.js';

const NANOSECONDS_PER_MINUTE = 60_000_000_000n;

const sameInstant = (a, b) => (a && b ? a.equals(b) : a === b);
const sameCause = (a, b) =>
    a && b
        ? a.limit === b.limit && a.id === b.id && a.edge === b.edge
        : a === b;
const sameSide = (a, b) =>
    sameInstant(a.earliest, b.earliest) &&
    sameInstant(a.latest, b.latest) &&
    sameCause(a.earliestCause, b.earliestCause) &&
    sameCause(a.latestCause, b.latestCause);
const sameWindow = (a, b) =>
    a && b ? sameSide(a.start, b.start) && sameSide(a.end, b.end) : a === b;
const sameMissed = (a, b) =>
    a && b ? a.limit === b.limit && a.instant.equals(b.instant) : a === b;
const sameScheduled = (a, b) =>
    a.length === b.length &&
    a.every(
        (scheduled, i) =>
            scheduled.planned === b[i].planned &&
            scheduled.start.equals(b[i].start) &&
            scheduled.end.equals(b[i].end),
    );

/** The problem that makes a dependency unusable, if any. */
function dependencyProblem(state, entry, dependency) {
    if (!state.entry(dependency.ref))
        return {
            code: 'unknown-ref',
            message: `${entry.id} is anchored to unknown entry ${dependency.ref}`,
            ids: [entry.id, dependency.ref],
        };
    if (!isExactDuration(dependency.offset))
        return {
            code: 'non-exact-offset',
            message: `${entry.id} has an offset in months or years to ${dependency.ref}`,
            ids: [entry.id],
        };
    if (dependency.offsetIn && !state.timeSets.has(dependency.offsetIn))
        return {
            code: 'unknown-time-set',
            message: `${entry.id} has an offset in unknown time set ${dependency.offsetIn}`,
            ids: [entry.id],
        };
    return undefined;
}

/** One problem per unusable dependency; a lock holds the same dependency twice. */
function dependencyProblems(state) {
    const problems = [];
    for (const entry of state.entries) {
        const messages = new Set();
        for (const planned of entry.planned)
            for (const { earliest, latest } of [planned.start, planned.end])
                for (const limit of [...earliest, ...latest]) {
                    if (isFixed(limit)) continue;
                    const problem = dependencyProblem(state, entry, limit);
                    if (!problem || messages.has(problem.message)) continue;
                    messages.add(problem.message);
                    problems.push(problem);
                }
    }
    return problems;
}

/** The window of the entry's first start and last end, or null. */
function entryWindow(entry, windows) {
    const first = windows.get(entry.planned[0]?.id);
    const last = windows.get(entry.planned.at(-1)?.id);
    return first && last ? { start: first.start, end: last.end } : null;
}

/** The instant of a dependency against the window's latest of its entry's edge. */
function windowLatestInstant(state, limit) {
    const latest = state.entry(limit.ref)?.window?.[limit.edge].latest;
    return (
        latest &&
        shiftByOffset(latest, limit, state, limit.side === 'after' ? 1 : -1)
    );
}

/** A `dropped-dependency` problem per dependency of `entry` in `givenWay`. */
function givenWayProblems(state, entry, givenWay) {
    return dependencyLimitsOf(entry)
        .filter(({ limit }) => givenWay.has(limit))
        .map(({ edge, list, limit }) => ({
            code: 'dropped-dependency',
            message: `${entry.id}.${edge}.${list} ${describeLimit(limit, state.timeZone)} gives way to the own times of ${entry.id}`,
            ids: [entry.id, limit.ref],
            limit,
            edge,
        }));
}

/**
 * Schedules every entry in dependency order (dependencies in `earliest` lists). A
 * dependency resolves against the scheduled edge of an entry scheduled before; a
 * dependency in `latest` to one not scheduled yet against its window's latest.
 * Cycle members see only entries scheduled before them, since they join
 * `scheduledSoFar` together. `late` is checked once all are scheduled.
 */
function scheduleEntries(
    state,
    sequence,
    { windows, droppedLimits, givenWay, ownWindows },
    now,
) {
    const scheduledSoFar = new Set();
    const problems = [];
    const resolveEarliest = (limit) =>
        isFixed(limit) || scheduledSoFar.has(state.entry(limit.ref))
            ? scheduledInstant(limit, state)
            : undefined;
    const resolveLatest = (limit) =>
        resolveEarliest(limit) ?? windowLatestInstant(state, limit);

    const resolvedBy = (resolve) => (limit) => ({
        instant: resolve(limit),
        limit,
    });

    // Under `conflicts` `'flag'` a dependency resolved past its edge's own
    // window gives way: it counts only up to the own bound.
    const givingWay = (planned, edge, list) => {
        const own = ownWindows?.get(planned.id)?.[edge];
        const bound = list === 'earliest' ? own?.latest : own?.earliest;
        const sign = list === 'earliest' ? 1 : -1;
        return (resolved) => {
            const { instant, limit } = resolved;
            if (!bound || !instant || isFixed(limit)) return resolved;
            if (sign * Temporal.Instant.compare(instant, bound) <= 0)
                return resolved;
            givenWay.add(limit);
            const cause =
                list === 'earliest' ? own.latestCause : own.earliestCause;
            return { instant: bound, limit: cause?.limit ?? null };
        };
    };
    const kept = (planned, edge, list, resolve) =>
        planned[edge][list]
            .filter((limit) => !droppedLimits.has(limit) || givenWay.has(limit))
            .map(resolvedBy(resolve))
            .map(givingWay(planned, edge, list));

    // `setBy`: the limit behind each instant, for `allowedEdgesOf`.
    const limitsOf = (entry, planned) => {
        const ownEndLatest = kept(planned, 'end', 'latest', resolveLatest);
        const windowEnd = windows.get(planned.id)?.end;
        const earliestStart = latestResolved(
            kept(planned, 'start', 'earliest', resolveEarliest),
        );
        const earliestEnd = latestResolved(
            kept(planned, 'end', 'earliest', resolveEarliest),
        );
        const endLatest = earliestResolved(
            entry.kind === 'group'
                ? ownEndLatest
                : [
                      ...ownEndLatest,
                      {
                          instant: windowEnd?.latest,
                          limit: windowEnd?.latestCause?.limit ?? null,
                      },
                  ],
        );
        return {
            earliestStart: earliestStart?.instant,
            earliestEnd: earliestEnd?.instant,
            endLatest: endLatest?.instant,
            setBy: {
                earliestStart: earliestStart?.limit,
                earliestEnd: earliestEnd?.limit,
                endLatest: endLatest?.limit,
            },
        };
    };

    const scheduleAndStore = (entry) => {
        const resolvedLimits = entry.planned.map((planned) =>
            limitsOf(entry, planned),
        );
        entry.resolvedLimits = resolvedLimits;
        const result = scheduleEntry(
            state,
            entry,
            (_, index) => resolvedLimits[index],
        );
        entry.scheduled = result.scheduled;
        problems.push(...result.problems);
        const overdue = overdueEffortOf(state, entry, now);
        const minutes = overdue && wholeMinutes(overdue);
        if (minutes)
            problems.push({
                code: 'overdue-effort',
                message: `${entry.id} has ${formatEffort(minutes)} of remaining effort before now`,
                ids: [entry.id],
            });
    };

    const { order, members, blocked } = sequence;
    for (const entry of order) {
        scheduleAndStore(entry);
        scheduledSoFar.add(entry);
    }
    for (const entry of members) scheduleAndStore(entry);
    for (const entry of members) scheduledSoFar.add(entry);
    for (const entry of blocked) {
        scheduleAndStore(entry);
        scheduledSoFar.add(entry);
    }
    const all = [...order, ...members, ...blocked];
    if (ownWindows) {
        for (const entry of all)
            for (const planned of entry.planned)
                kept(planned, 'start', 'latest', resolveLatest);
    }
    for (const entry of all)
        problems.push(
            ...lateProblems(state, entry, (limit) =>
                givenWay.has(limit)
                    ? undefined
                    : scheduledInstant(limit, state),
            ),
        );
    for (const entry of all)
        problems.push(...givenWayProblems(state, entry, givenWay));
    return problems;
}

/** `duration` rounded down to whole minutes, or null under a minute. */
function wholeMinutes(duration) {
    const nanoseconds = durationNanoseconds(exactDuration(duration));
    const minutes = nanoseconds - (nanoseconds % NANOSECONDS_PER_MINUTE);
    return minutes > 0n ? nanosecondsToDuration(minutes) : null;
}

/**
 * The entries whose `slackOf` may read the scheduled edges of `ids`: those,
 * the entries anchored to them or by them, and every entry that pushes one
 * of these through `earliest` dependencies, transitively.
 * @returns {Set<string>}
 */
function slackReadersOf(state, ids) {
    const readers = new Set();
    const pending = [];
    const add = (id) => {
        if (readers.has(id) || !state.entry(id)) return;
        readers.add(id);
        pending.push(id);
    };
    for (const id of ids) {
        add(id);
        for (const { ref } of dependenciesOf(state.entry(id))) add(ref);
        for (const dependent of state.dependents(id)) add(dependent.id);
    }
    while (pending.length > 0)
        for (const { ref } of dependenciesOf(state.entry(pending.pop()), [
            'earliest',
        ]))
            add(ref);
    return readers;
}

/**
 * Recomputes `scheduled`, `window` and `resolvedLimits` of every entry from
 * `planned` and `progress`: the windows from all limits, then each entry
 * inside its window by its `resolvedLimits`. `now` only marks overdue
 * effort; it is recorded as `state.scheduledAt`. `changed` holds the entries
 * whose `scheduled`, `window` or `missedLatestOf` changed: everything a chart
 * draws from the schedule.
 * @param {import('./state.js').State} state
 * @param {Temporal.Instant} now one instant for the whole run
 * @returns {{ changed: Set<string>, problems: object[] }}
 */
export function schedule(state, now = state.now ?? Temporal.Now.instant()) {
    const before = state.entries.map((entry) => ({
        entry,
        scheduled: entry.scheduled,
        window: entry.window ?? null,
        missed: missedLatestOf(state, entry),
    }));
    state.scheduledAt = now;
    const sequence = state.order();
    const problems = dependencyProblems(state);
    const { members } = sequence;
    if (members.length > 0) {
        problems.push({
            code: 'cycle',
            message: `circular dependencies among ${members.map((e) => e.id).join(', ')}`,
            ids: members.map((e) => e.id),
        });
    }
    const windowed = computeWindows(state, sequence);
    state.givenWay = windowed.givenWay;
    problems.push(...windowed.problems);
    for (const entry of state.entries)
        entry.window = entryWindow(entry, windowed.windows);
    problems.push(...scheduleEntries(state, sequence, windowed, now));

    const rescheduled = before
        .filter(
            ({ entry, scheduled }) =>
                !sameScheduled(entry.scheduled, scheduled),
        )
        .map(({ entry }) => entry.id);
    const changed = new Set([
        ...slackReadersOf(state, rescheduled),
        ...before
            .filter(
                ({ entry, window, missed }) =>
                    !sameWindow(entry.window, window) ||
                    !sameMissed(missedLatestOf(state, entry), missed),
            )
            .map(({ entry }) => entry.id),
    ]);
    return { changed, problems };
}
