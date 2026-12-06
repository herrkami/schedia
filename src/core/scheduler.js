import {
    Temporal,
    formatEffort,
    isExactDuration,
} from '../time/temporal_utils.js';
import { overdueEffortOf } from './derived.js';
import { isFixed, resolveAnchor } from './limits.js';
import { placeEntry } from './placement.js';
import { earliestOf, latestOf } from './propagators.js';
import { computeWindows } from './windows.js';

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

function anchorProblems(state) {
    const problems = [];
    for (const entry of state.entries)
        for (const planned of entry.planned)
            for (const { earliest, latest } of [planned.start, planned.end])
                for (const limit of [...earliest, ...latest]) {
                    if (isFixed(limit)) continue;
                    const problem = anchorProblem(state, entry, limit);
                    if (problem) problems.push(problem);
                }
    return problems;
}

/** The window of the entry's first start and last end, or null. */
function entryWindow(entry, windows) {
    const first = windows.get(entry.planned[0]?.id);
    const last = windows.get(entry.planned.at(-1)?.id);
    return first && last ? { start: first.start, end: last.end } : null;
}

/**
 * Places every entry in anchor order, its anchors resolved against the
 * scheduled edges of the entries placed before it. Cycle members see only
 * entries placed before them, since they join `placed` together.
 */
function placeAll(state, sequence, { windows, droppedLimits }, now) {
    const placed = new Set();
    const problems = [];
    const resolve = (limit) => {
        if (isFixed(limit)) return limit;
        const target = state.entry(limit.ref);
        return placed.has(target)
            ? resolveAnchor(target, limit, state)
            : undefined;
    };
    const resolveAll = (limits) =>
        limits.map((limit) => ({ limit, instant: resolve(limit) }));

    const limitsOf = (entry) => (planned) => {
        const endLatestLimits = resolveAll(planned.end.latest);
        const ownEndLatest = earliestOf(
            endLatestLimits
                .filter(({ limit }) => !droppedLimits.has(limit))
                .map(({ instant }) => instant),
        );
        return {
            earliestStart: latestOf(planned.start.earliest.map(resolve)),
            endLatest:
                entry.kind === 'group'
                    ? ownEndLatest
                    : earliestOf([
                          ownEndLatest,
                          windows.get(planned.id)?.end.latest,
                      ]),
            startLatestLimits: resolveAll(planned.start.latest),
            endLatestLimits,
        };
    };

    const place = (entry) => {
        const placement = placeEntry(state, entry, limitsOf(entry));
        entry.scheduled = placement.scheduled;
        problems.push(...placement.problems);
        const overdue = overdueEffortOf(state, entry, now);
        if (overdue)
            problems.push({
                code: 'overdue-effort',
                message: `${entry.id} has ${formatEffort(overdue)} of remaining effort before now`,
                ids: [entry.id],
            });
    };

    const { order, members, blocked } = sequence;
    for (const entry of order) {
        place(entry);
        placed.add(entry);
    }
    for (const entry of members) place(entry);
    for (const entry of members) placed.add(entry);
    for (const entry of blocked) {
        place(entry);
        placed.add(entry);
    }
    return problems;
}

/**
 * Recomputes `scheduled` and `window` of every entry from `planned` and
 * `progress`: the windows from all limits, then each entry inside its
 * window. `now` only marks overdue effort; it is recorded as
 * `state.scheduledAt`.
 * @param {import('./state.js').State} state
 * @param {Temporal.Instant} now one instant for the whole run
 * @returns {{ changed: Set<string>, problems: object[] }}
 */
export function schedule(state, now = state.now ?? Temporal.Now.instant()) {
    const before = state.entries.map((entry) => ({
        entry,
        scheduled: entry.scheduled,
        window: entry.window ?? null,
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
    problems.push(...placeAll(state, sequence, windowed, now));

    const changed = new Set(
        before
            .filter(
                ({ entry, scheduled, window }) =>
                    !sameScheduled(entry.scheduled, scheduled) ||
                    !sameWindow(entry.window, window),
            )
            .map(({ entry }) => entry.id),
    );
    return { changed, problems };
}
