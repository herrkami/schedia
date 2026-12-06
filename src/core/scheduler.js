import {
    Temporal,
    durationNanoseconds,
    exactDuration,
    isExactDuration,
} from '../time/temporal_utils.js';
import { isFixed, latestEndSetBy } from './bounds.js';
import { placeSequentially } from './placement.js';
import {
    earliestOf,
    latestOf,
    latestStart,
    limitFromDependent,
    resolveReference,
    slackBetween,
} from './propagators.js';
import { effortSplit } from './progress.js';

const references = (bounds) => bounds.filter((bound) => !isFixed(bound));

const sameInstant = (a, b) => (a && b ? a.equals(b) : a === b);
const exactNanoseconds = (duration) =>
    durationNanoseconds(exactDuration(duration));
const sameSetBy = (a, b) =>
    a && b ? a.until === b.until && a.dependent === b.dependent : a === b;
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
 * Resolves bounds against the entries placed so far in one pass; a
 * reference to an entry not yet placed is unusable. Reports bound problems
 * to `problems` unless it is null.
 */
function boundResolver(state, problems) {
    const placed = new Set();
    const report = (code, message, ids) =>
        problems?.push({ code, message, ids });

    function resolve(entry, bound) {
        if (isFixed(bound)) return bound;
        const target = state.entry(bound.ref);
        if (!target) {
            report(
                'unknown-ref',
                `${entry.id} references unknown entry ${bound.ref}`,
                [entry.id, bound.ref],
            );
            return undefined;
        }
        if (bound.offset && !isExactDuration(bound.offset)) {
            report(
                'non-exact-offset',
                `${entry.id} has an offset in months or years to ${bound.ref}`,
                [entry.id],
            );
            return undefined;
        }
        if (!placed.has(target)) return undefined;
        return resolveReference(target, bound);
    }

    return { resolve, markPlaced: (entry) => placed.add(entry) };
}

/**
 * Calls `place` on every entry in reference order. Cycle members see only
 * entries placed before them, since they join `placed` together.
 */
function inReferenceOrder({ order, members, blocked }, resolver, place) {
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
 * its `from` references, transitively. Cycle members follow nothing.
 * @returns {(bound: object) => Set<string>} the entries a bound's instant
 *   moves with: none for a fixed bound
 */
function boundMovement(state, { members }) {
    const cyclic = new Set(members.map((entry) => entry.id));
    const followed = new Map();
    function follows(id) {
        if (followed.has(id)) return followed.get(id);
        const ids = new Set();
        followed.set(id, ids);
        const entry = state.entry(id);
        if (!entry || cyclic.has(id)) return ids;
        for (const planned of entry.planned)
            for (const bound of references(planned.from)) {
                ids.add(bound.ref);
                for (const ref of follows(bound.ref)) ids.add(ref);
            }
        return ids;
    }
    const none = new Set();
    return (bound) =>
        isFixed(bound) ? none : new Set([bound.ref, ...follows(bound.ref)]);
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
 * can resolve their references.
 * @returns {Map<string, object>} timing keyed by PlannedSlot id
 */
function scheduleForward(state, sequence, problems, now) {
    const timing = new Map();
    const resolver = boundResolver(state, problems);
    inReferenceOrder(sequence, resolver, (entry) => {
        const split = effortSplit(entry);
        for (const planned of entry.planned) {
            const until = planned.until.map((bound) => ({
                bound,
                instant: resolver.resolve(entry, bound),
            }));
            const ownLatestEnd = earliestOf(until.map((u) => u.instant));
            timing.set(planned.id, {
                earliestStart: latestOf(
                    planned.from.map((bound) => resolver.resolve(entry, bound)),
                ),
                until,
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
 * Phase 2, in reverse reference order: each PlannedSlot's latest end
 * including the limits its dependents impose, and the latest start of its
 * remaining effort. A PlannedSlot must also end by the next one's latest
 * start. A limit that moves with an entry is not imposed on it: no move of
 * that entry can meet it, so the miss stays with the entry that set it.
 */
function propagateBackward(state, sequence, timing) {
    const { order, members, blocked } = sequence;
    const { availability, timeZone } = state;
    const cyclic = new Set(members);
    const movesWith = boundMovement(state, sequence);

    function impose(bound, mustMeetBy, dependent) {
        const target = state.entry(bound.ref);
        if (!target || cyclic.has(target)) return;
        if (mustMeetBy.movesWith.has(target.id)) return;
        for (const planned of target.planned) {
            const limit = limitFromDependent(
                target,
                planned,
                mustMeetBy.instant,
                bound,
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
            const { until, dependentsLimit } = plannedTiming;
            const dependents = {
                instant: dependentsLimit,
                movesWith: plannedTiming.dependentsLimitMovesWith,
            };
            const ownLimits = until.map(({ bound, instant }) => ({
                instant,
                movesWith: movesWith(bound),
            }));
            plannedTiming.latestEnd = earliestOf([
                plannedTiming.ownLatestEnd,
                dependentsLimit,
            ]);
            plannedTiming.latestEndSetBy = latestEndSetBy(
                until,
                dependentsLimit,
                plannedTiming.limitingDependent,
            );
            if (entry.kind === 'group') {
                // Its resolved until references are its children's own ends.
                const passed = earliestLimit([
                    ...ownLimits.filter((limit) => !limit.movesWith.size),
                    dependents,
                ]);
                if (!passed) continue;
                for (const bound of references(planned.until))
                    impose(bound, passed, entry.id);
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
            for (const bound of references(planned.from))
                impose(bound, nextLatestStart, entry.id);
        }
    }
}

/**
 * Phase 3: places every entry against its re-resolved `from` bounds and its
 * full latest end; groups span their re-resolved bounds.
 */
function placeFinal(state, sequence, timing, problems, now) {
    const resolver = boundResolver(state, null);
    inReferenceOrder(sequence, resolver, (entry) => {
        const resolveAll = (bounds) =>
            bounds.map((bound) => resolver.resolve(entry, bound));
        const finalLimits = new Map();
        for (const planned of entry.planned) {
            const plannedTiming = timing.get(planned.id);
            plannedTiming.earliestStart = latestOf(resolveAll(planned.from));
            let latestEnd;
            if (entry.kind === 'group') {
                const until = planned.until.map((bound) => ({
                    bound,
                    instant: resolver.resolve(entry, bound),
                }));
                latestEnd = earliestOf(until.map((u) => u.instant));
                plannedTiming.latestEnd = earliestOf([
                    latestEnd,
                    plannedTiming.dependentsLimit,
                ]);
                plannedTiming.latestEndSetBy = latestEndSetBy(
                    until,
                    plannedTiming.dependentsLimit,
                    plannedTiming.limitingDependent,
                );
            } else if (plannedTiming.ownLatestEnd) {
                latestEnd = plannedTiming.latestEnd;
            }
            const { earliestStart, until, done, remaining } = plannedTiming;
            finalLimits.set(planned, {
                earliestStart,
                latestEnd,
                until,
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
            message: `circular references among ${members.map((e) => e.id).join(', ')}`,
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
