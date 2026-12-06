import {
    Temporal,
    durationNanoseconds,
    exactDuration,
    isExactDuration,
} from '../time/temporal_utils.js';
import {
    isFixed,
    isUsableGap,
    latestEndSetBy,
    resolveAnchor,
    shiftByGap,
} from './limits.js';
import { placeSequentially } from './placement.js';
import {
    earliestOf,
    latestOf,
    latestStart,
    limitFromDependent,
    slackBetween,
} from './propagators.js';
import { effortSplit } from './progress.js';

const anchors = (limits) => limits.filter((limit) => !isFixed(limit));

const sameInstant = (a, b) => (a && b ? a.equals(b) : a === b);
const exactNanoseconds = (duration) =>
    durationNanoseconds(exactDuration(duration));
const sameSetBy = (a, b) =>
    a && b ? a.limit === b.limit && a.dependent === b.dependent : a === b;
const sameDuration = (a, b) =>
    a && b ? exactNanoseconds(a) === exactNanoseconds(b) : a === b;
const sameScheduled = (a, b) =>
    a.length === b.length &&
    a.every(
        (scheduled, i) =>
            scheduled.planned === b[i].planned &&
            scheduled.start.equals(b[i].start) &&
            scheduled.end.equals(b[i].end),
    );

/**
 * Resolves limits against the entries placed so far in one pass; an anchor
 * to an entry not yet placed is unusable. Reports limit problems to
 * `problems` unless it is null.
 */
function limitResolver(state, problems) {
    const placed = new Set();
    const report = (code, message, ids) =>
        problems?.push({ code, message, ids });

    function resolve(entry, limit) {
        if (isFixed(limit)) return limit;
        const target = state.entry(limit.ref);
        if (!target) {
            report(
                'unknown-ref',
                `${entry.id} is anchored to unknown entry ${limit.ref}`,
                [entry.id, limit.ref],
            );
            return undefined;
        }
        if (!isExactDuration(limit.gap)) {
            report(
                'non-exact-gap',
                `${entry.id} has a gap in months or years to ${limit.ref}`,
                [entry.id],
            );
            return undefined;
        }
        if (limit.gapIn && !state.timeSets.has(limit.gapIn)) {
            report(
                'unknown-time-set',
                `${entry.id} has a gap in unknown time set ${limit.gapIn}`,
                [entry.id],
            );
            return undefined;
        }
        if (!placed.has(target)) return undefined;
        return resolveAnchor(target, limit, state);
    }

    return { resolve, markPlaced: (entry) => placed.add(entry) };
}

/**
 * Calls `place` on every entry in anchor order. Cycle members see only
 * entries placed before them, since they join `placed` together.
 */
function inAnchorOrder({ order, members, blocked }, resolver, place) {
    for (const entry of order) {
        place(entry);
        resolver.markPlaced(entry);
    }
    for (const entry of members) place(entry);
    for (const entry of members) resolver.markPlaced(entry);
    for (const entry of blocked) {
        place(entry);
        resolver.markPlaced(entry);
    }
}

/**
 * Per entry id, the ids of the entries whose position it follows through
 * its `start.earliest` anchors, transitively. Cycle members follow nothing.
 * @returns {(limit: object) => Set<string>} the entries a limit's instant
 *   moves with: none for a fixed limit
 */
function limitMovement(state, { members }) {
    const cyclic = new Set(members.map((entry) => entry.id));
    const followed = new Map();
    function follows(id) {
        if (followed.has(id)) return followed.get(id);
        const ids = new Set();
        followed.set(id, ids);
        const entry = state.entry(id);
        if (!entry || cyclic.has(id)) return ids;
        for (const planned of entry.planned)
            for (const anchor of anchors(planned.start.earliest)) {
                ids.add(anchor.ref);
                for (const ref of follows(anchor.ref)) ids.add(ref);
            }
        return ids;
    }
    const none = new Set();
    return (limit) =>
        isFixed(limit) ? none : new Set([limit.ref, ...follows(limit.ref)]);
}

/** The earliest of `{ instant, movesWith }` limits, or undefined. */
const earliestLimit = (limits) =>
    limits.reduce(
        (earliest, limit) =>
            limit?.instant &&
            (!earliest ||
                Temporal.Instant.compare(limit.instant, earliest.instant) < 0)
                ? limit
                : earliest,
        undefined,
    );

/**
 * Phase 1: per PlannedSlot its earliest start, own latest end and effort
 * split; then places the entry against these alone so that its dependents
 * can resolve their anchors.
 * @returns {Map<string, object>} timing keyed by PlannedSlot id
 */
function scheduleForward(state, sequence, problems, now) {
    const timing = new Map();
    const resolver = limitResolver(state, problems);
    inAnchorOrder(sequence, resolver, (entry) => {
        const split = effortSplit(entry);
        for (const planned of entry.planned) {
            const endLatest = planned.end.latest.map((limit) => ({
                limit,
                instant: resolver.resolve(entry, limit),
            }));
            const ownLatestEnd = earliestOf(endLatest.map((u) => u.instant));
            timing.set(planned.id, {
                earliestStart: latestOf(
                    planned.start.earliest.map((limit) =>
                        resolver.resolve(entry, limit),
                    ),
                ),
                endLatest,
                ownLatestEnd,
                latestEnd: ownLatestEnd,
                ...split.get(planned.id),
            });
        }
        entry.scheduled = placeSequentially(
            state,
            entry,
            (planned) => timing.get(planned.id),
            now,
        ).scheduled;
    });
    return timing;
}

/**
 * Phase 2, in reverse anchor order: each PlannedSlot's latest end
 * including the limits its dependents impose, and the latest start of its
 * remaining effort. A PlannedSlot must also end by the next one's latest
 * start. A limit that moves with an entry is not imposed on it: no move of
 * that entry can meet it, so the miss stays with the entry that set it.
 */
function propagateBackward(state, sequence, timing) {
    const { order, members, blocked } = sequence;
    const { availability, timeZone } = state;
    const cyclic = new Set(members);
    const movesWith = limitMovement(state, sequence);

    function impose(anchor, mustMeetBy, dependent) {
        const target = state.entry(anchor.ref);
        if (!target || cyclic.has(target)) return;
        if (mustMeetBy.movesWith.has(target.id)) return;
        if (!isUsableGap(anchor, state)) return;
        const edgeLatest = shiftByGap(
            mustMeetBy.instant,
            anchor,
            state,
            anchor.side === 'after' ? -1 : 1,
        );
        if (!edgeLatest) return;
        for (const planned of target.planned) {
            const limit = limitFromDependent(
                target,
                planned,
                edgeLatest,
                anchor.edge,
                availability,
                timeZone,
            );
            const targetTiming = timing.get(planned.id);
            if (
                limit &&
                (!targetTiming.dependentsLimit ||
                    Temporal.Instant.compare(
                        limit,
                        targetTiming.dependentsLimit,
                    ) < 0)
            ) {
                targetTiming.dependentsLimit = limit;
                targetTiming.dependentsLimitMovesWith = mustMeetBy.movesWith;
                targetTiming.limitingDependent = dependent;
            }
        }
    }

    for (const entry of [...order, ...blocked].reverse()) {
        let nextLatestStart;
        for (const planned of [...entry.planned].reverse()) {
            const plannedTiming = timing.get(planned.id);
            const { endLatest, dependentsLimit } = plannedTiming;
            const dependents = {
                instant: dependentsLimit,
                movesWith: plannedTiming.dependentsLimitMovesWith,
            };
            const ownLimits = endLatest.map(({ limit, instant }) => ({
                instant,
                movesWith: movesWith(limit),
            }));
            plannedTiming.latestEnd = earliestOf([
                plannedTiming.ownLatestEnd,
                dependentsLimit,
            ]);
            plannedTiming.latestEndSetBy = latestEndSetBy(
                endLatest,
                dependentsLimit,
                plannedTiming.limitingDependent,
            );
            if (entry.kind === 'group') {
                // Its resolved end.latest anchors are its children's own ends.
                const passed = earliestLimit([
                    ...ownLimits.filter((limit) => !limit.movesWith.size),
                    dependents,
                ]);
                if (!passed) continue;
                for (const anchor of anchors(planned.end.latest))
                    impose(anchor, passed, entry.id);
                continue;
            }
            const latestEndLimit = earliestLimit([
                ...ownLimits,
                dependents,
                nextLatestStart,
            ]);
            plannedTiming.latestStart = latestStart(
                plannedTiming.remaining,
                latestEndLimit?.instant,
                availability,
                timeZone,
            );
            if (!plannedTiming.latestStart) continue;
            nextLatestStart = {
                instant: plannedTiming.latestStart,
                movesWith: latestEndLimit.movesWith,
            };
            for (const anchor of anchors(planned.start.earliest))
                impose(anchor, nextLatestStart, entry.id);
        }
    }
}

/**
 * Phase 3: places every entry against its re-resolved `start.earliest`
 * limits and its full latest end; groups span their re-resolved limits.
 */
function placeFinal(state, sequence, timing, problems, now) {
    const resolver = limitResolver(state, null);
    inAnchorOrder(sequence, resolver, (entry) => {
        const resolveAll = (limits) =>
            limits.map((limit) => resolver.resolve(entry, limit));
        const finalLimits = new Map();
        for (const planned of entry.planned) {
            const plannedTiming = timing.get(planned.id);
            plannedTiming.earliestStart = latestOf(
                resolveAll(planned.start.earliest),
            );
            let latestEnd;
            if (entry.kind === 'group') {
                const endLatest = planned.end.latest.map((limit) => ({
                    limit,
                    instant: resolver.resolve(entry, limit),
                }));
                latestEnd = earliestOf(endLatest.map((u) => u.instant));
                plannedTiming.latestEnd = earliestOf([
                    latestEnd,
                    plannedTiming.dependentsLimit,
                ]);
                plannedTiming.latestEndSetBy = latestEndSetBy(
                    endLatest,
                    plannedTiming.dependentsLimit,
                    plannedTiming.limitingDependent,
                );
            } else if (plannedTiming.ownLatestEnd) {
                latestEnd = plannedTiming.latestEnd;
            }
            const { earliestStart, endLatest, done, remaining } = plannedTiming;
            finalLimits.set(planned, {
                earliestStart,
                latestEnd,
                endLatest,
                done,
                remaining,
            });
        }
        const placement = placeSequentially(
            state,
            entry,
            (planned) => finalLimits.get(planned),
            now,
        );
        for (const [id, instant] of placement.remainingEarliestStart)
            timing.get(id).remainingEarliestStart = instant;
        entry.scheduled = placement.scheduled;
        problems.push(...placement.problems);
    });
}

/**
 * The least slack of an entry's PlannedSlots: for a task, of its remaining
 * effort; null for a group or a fully done task.
 */
function slackOf(state, entry, timing) {
    if (entry.kind === 'group') return null;
    return entry.planned
        .map((planned) => {
            const plannedTiming = timing.get(planned.id);
            if (entry.kind !== 'task')
                return slackBetween(
                    plannedTiming.earliestStart,
                    plannedTiming.latestStart,
                    state.availability,
                    entry.kind,
                );
            if (plannedTiming.remaining.sign === 0) return null;
            return slackBetween(
                plannedTiming.remainingEarliestStart,
                plannedTiming.latestStart,
                state.availability,
                entry.kind,
            );
        })
        .reduce(
            (least, slack) =>
                slack &&
                (!least || exactNanoseconds(slack) < exactNanoseconds(least))
                    ? slack
                    : least,
            null,
        );
}

/**
 * Recomputes `scheduled`, `latestEnd`, `latestEndSetBy` and `slack` of
 * every entry from `planned` and `progress`, placing remaining effort no
 * earlier than `now`, which it records as `state.scheduledAt`.
 * @param {import('./state.js').State} state
 * @param {Temporal.Instant} now one instant for the whole run
 * @returns {{ changed: Set<string>, problems: object[] }}
 */
export function schedule(state, now = state.now ?? Temporal.Now.instant()) {
    const before = state.entries.map((entry) => ({
        entry,
        scheduled: entry.scheduled,
        latestEnd: entry.latestEnd ?? null,
        latestEndSetBy: entry.latestEndSetBy ?? null,
        slack: entry.slack ?? null,
    }));
    state.scheduledAt = now;
    const sequence = state.order();
    const problems = [];
    const timing = scheduleForward(state, sequence, problems, now);
    const { members } = sequence;
    if (members.length > 0) {
        problems.push({
            code: 'cycle',
            message: `circular anchors among ${members.map((e) => e.id).join(', ')}`,
            ids: members.map((e) => e.id),
        });
    }
    propagateBackward(state, sequence, timing);
    placeFinal(state, sequence, timing, problems, now);

    const cyclic = new Set(members);
    for (const entry of state.entries) {
        const isPlaced = !cyclic.has(entry) && entry.scheduled.length > 0;
        entry.latestEnd = isPlaced
            ? (timing.get(entry.planned.at(-1).id).latestEnd ?? null)
            : null;
        entry.latestEndSetBy = entry.latestEnd
            ? (timing.get(entry.planned.at(-1).id).latestEndSetBy ?? null)
            : null;
        entry.slack = isPlaced ? slackOf(state, entry, timing) : null;
    }
    const changed = new Set(
        before
            .filter(
                ({ entry, scheduled, latestEnd, latestEndSetBy, slack }) =>
                    !sameScheduled(entry.scheduled, scheduled) ||
                    !sameInstant(entry.latestEnd, latestEnd) ||
                    !sameSetBy(entry.latestEndSetBy, latestEndSetBy) ||
                    !sameDuration(entry.slack, slack),
            )
            .map(({ entry }) => entry.id),
    );
    return { changed, problems };
}
