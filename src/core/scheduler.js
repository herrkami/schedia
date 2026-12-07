import {
    Temporal,
    durationNanoseconds,
    exactDuration,
    formatEffort,
    isExactDuration,
    nanosecondsToDuration,
} from '../time/temporal_utils.js';
import { missedLatestOf, overdueEffortOf } from './derived.js';
import { anchorsOf, isFixed, scheduledInstant, shiftByGap } from './limits.js';
import { earliestResolved, latestResolved } from './propagators.js';
import {
    earliestAllowedStart,
    lateProblems,
    scheduleEntry,
} from './schedule_entry.js';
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

/** The problem that makes an anchor unusable, if any. */
function anchorProblem(state, entry, anchor) {
    if (!state.entry(anchor.ref))
        return {
            code: 'unknown-ref',
            message: `${entry.id} is anchored to unknown entry ${anchor.ref}`,
            ids: [entry.id, anchor.ref],
        };
    if (!isExactDuration(anchor.gap))
        return {
            code: 'non-exact-gap',
            message: `${entry.id} has a gap in months or years to ${anchor.ref}`,
            ids: [entry.id],
        };
    if (anchor.gapIn && !state.timeSets.has(anchor.gapIn))
        return {
            code: 'unknown-time-set',
            message: `${entry.id} has a gap in unknown time set ${anchor.gapIn}`,
            ids: [entry.id],
        };
    return undefined;
}

/** One problem per unusable anchor; a lock holds the same anchor twice. */
function anchorProblems(state) {
    const problems = [];
    for (const entry of state.entries) {
        const messages = new Set();
        for (const planned of entry.planned)
            for (const { earliest, latest } of [planned.start, planned.end])
                for (const limit of [...earliest, ...latest]) {
                    if (isFixed(limit)) continue;
                    const problem = anchorProblem(state, entry, limit);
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

/** The instant of an anchor against the window's latest of its entry's edge. */
function windowLatestInstant(state, limit) {
    const latest = state.entry(limit.ref)?.window?.[limit.edge].latest;
    return (
        latest &&
        shiftByGap(latest, limit, state, limit.side === 'after' ? 1 : -1)
    );
}

/**
 * Schedules every entry in anchor order (anchors in `earliest` lists). An
 * anchor resolves against the scheduled edge of an entry scheduled before; an
 * anchor in `latest` to one not scheduled yet against its window's latest.
 * Cycle members see only entries scheduled before them, since they join
 * `scheduledSoFar` together. `late` is checked once all are scheduled.
 */
function scheduleEntries(state, sequence, { windows, droppedLimits }, now) {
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

    // `setBy`: the limit behind each instant, for `allowedEdgesOf`.
    const limitsOf = (entry, planned) => {
        const ownEndLatest = planned.end.latest
            .filter((limit) => !droppedLimits.has(limit))
            .map(resolvedBy(resolveLatest));
        const windowEnd = windows.get(planned.id)?.end;
        const earliestStart = latestResolved(
            planned.start.earliest.map(resolvedBy(resolveEarliest)),
        );
        const earliestEnd = latestResolved(
            planned.end.earliest.map(resolvedBy(resolveEarliest)),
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
        if (entry.kind !== 'group' && resolvedLimits.length > 0)
            resolvedLimits[0].earliestAllowedStart =
                earliestAllowedStart(
                    state,
                    entry,
                    entry.planned.map((planned, index) => ({
                        planned,
                        limits: resolvedLimits[index],
                    })),
                ) ?? null;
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
    for (const entry of [...order, ...members, ...blocked])
        problems.push(
            ...lateProblems(state, entry, (limit) =>
                scheduledInstant(limit, state),
            ),
        );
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
 * of these through `earliest` anchors, transitively.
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
        for (const { ref } of anchorsOf(state.entry(id))) add(ref);
        for (const dependent of state.dependents(id)) add(dependent.id);
    }
    while (pending.length > 0)
        for (const { ref } of anchorsOf(state.entry(pending.pop()), [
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
    const problems = anchorProblems(state);
    const { members } = sequence;
    if (members.length > 0) {
        problems.push({
            code: 'cycle',
            message: `circular anchors among ${members.map((e) => e.id).join(', ')}`,
            ids: members.map((e) => e.id),
        });
    }
    const windowed = computeWindows(state, sequence);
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
