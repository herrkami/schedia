import {
    Temporal,
    add,
    durationNanoseconds,
    exactDuration,
    formatEffort,
    formatTime,
    isExactDuration,
    nanosecondsBetween,
    nanosecondsToDuration,
} from '../time/temporal_utils.js';
import {
    SEARCH_LIMIT_YEARS,
    earliestOf,
    latestOf,
    latestStart,
    limitFromDependent,
    resolveReference,
    slackBetween,
} from './propagators.js';
import { effortSplit } from './progress.js';

const isFixed = (bound) => bound instanceof Temporal.Instant;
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

/** A bound as a spec writes it, e.g. for a problem message. */
export function describeBound(bound, timeZone) {
    if (isFixed(bound)) return formatTime(bound, timeZone);
    const text = `${bound.ref}.${bound.at}`;
    if (!bound.offset || bound.offset.sign === 0) return text;
    const sign = bound.offset.sign < 0 ? '-' : '+';
    return `${text} ${sign} ${formatEffort(bound.offset.abs())}`;
}

/**
 * What sets a latest end: the earliest resolved `until` bound, else the
 * dependent behind `dependentsLimit`. An own bound wins a tie, then the first
 * in list order.
 * @returns {{ until: object } | { dependent: string } | null}
 */
function latestEndSetBy(until, dependentsLimit, dependent) {
    let own;
    for (const candidate of until)
        if (
            candidate.instant &&
            (!own ||
                Temporal.Instant.compare(candidate.instant, own.instant) < 0)
        )
            own = candidate;
    if (
        own &&
        (!dependentsLimit ||
            Temporal.Instant.compare(own.instant, dependentsLimit) <= 0)
    )
        return { until: own.bound };
    return dependentsLimit && dependent ? { dependent } : null;
}

/** One `late` problem per resolved `until` bound that `end` misses. */
function lateProblems(state, entry, end, until) {
    return until
        .filter(
            ({ instant }) =>
                instant && Temporal.Instant.compare(end, instant) > 0,
        )
        .map(({ bound, instant }) => {
            const excess = formatEffort(
                nanosecondsToDuration(nanosecondsBetween(instant, end)),
            );
            const missed = describeBound(bound, state.timeZone);
            return {
                code: 'late',
                message: `${entry.id} ends ${excess} after its until bound ${missed}`,
                ids: [entry.id],
            };
        });
}

const failed = (entry, code, message) => ({
    scheduled: [],
    problems: [{ code, message, ids: [entry.id] }],
});
const noAvailableTime = (entry) =>
    failed(
        entry,
        'no-available-time',
        `${entry.id} finds no available time within ${SEARCH_LIMIT_YEARS} years`,
    );

/**
 * Places the one PlannedSlot of a milestone or group; both ignore now.
 * @returns {{ scheduled: object[], problems: object[] }}
 */
function placeFixed(state, entry, planned, limits) {
    const scheduledSlot = (start, end) => ({ planned: planned.id, start, end });
    const { earliestStart: start, latestEnd, until } = limits;
    const hasFrom = planned.from.length > 0;
    if (entry.kind === 'group') {
        if (!start || !latestEnd)
            return failed(
                entry,
                'missing-bound',
                `${entry.id} needs a usable from and until bound`,
            );
        if (Temporal.Instant.compare(latestEnd, start) < 0)
            return failed(
                entry,
                'empty-group',
                `${entry.id} ends before it starts`,
            );
        return { scheduled: [scheduledSlot(start, latestEnd)], problems: [] };
    }
    if (hasFrom ? !start : !latestEnd)
        return failed(
            entry,
            'missing-bound',
            `${entry.id} has no usable ${hasFrom ? 'from' : 'until'} bound`,
        );
    const instant = start ?? latestEnd;
    return {
        scheduled: [scheduledSlot(instant, instant)],
        problems: hasFrom ? lateProblems(state, entry, instant, until) : [],
    };
}

/** The failure placing a task's PlannedSlot would end in before taking time. */
function taskFailure(entry, planned, limits) {
    const hasFrom = planned.from.length > 0;
    if (hasFrom ? !limits.earliestStart : !limits.latestEnd)
        return failed(
            entry,
            'missing-bound',
            `${entry.id} has no usable ${hasFrom ? 'from' : 'until'} bound`,
        );
    if (planned.effort.sign <= 0)
        return failed(
            entry,
            'non-positive-effort',
            `${entry.id} needs a positive effort`,
        );
    if (!isExactDuration(planned.effort))
        return failed(
            entry,
            'non-exact-effort',
            `${entry.id} has an effort in months or years`,
        );
    return undefined;
}

/** Available Intervals for `effort` from `start` on; [] for zero effort. */
function takeAfter(state, start, effort) {
    if (effort.sign === 0) return [];
    const limit = add(start, SEARCH_LIMIT_YEARS, 'year', state.timeZone);
    return state.availability.take(start, effort, limit);
}

/** Available Intervals for `effort` ending by `end`; [] for zero effort. */
function takeBefore(state, end, effort) {
    if (effort.sign === 0) return [];
    const limit = add(end, -SEARCH_LIMIT_YEARS, 'year', state.timeZone);
    return state.availability.takeBefore(end, effort, limit);
}

/** Intervals of a done part and its remaining effort, joined where they touch. */
function joined(doneTaken, remainingTaken) {
    const last = doneTaken.at(-1);
    const [first, ...rest] = remainingTaken;
    if (!last || !first || !last.end.equals(first.start))
        return [...doneTaken, ...remainingTaken];
    return [
        ...doneTaken.slice(0, -1),
        { start: last.start, end: first.end },
        ...rest,
    ];
}

function taskPlacement(state, entry, planned, intervals, until) {
    return {
        scheduled: intervals.map(({ start, end }) => ({
            planned: planned.id,
            start,
            end,
        })),
        problems: lateProblems(state, entry, intervals.at(-1).end, until),
    };
}

/**
 * Places a task's PlannedSlots with `from` first to last, none starting
 * before the previous one ends. A done part starts at the earliest start;
 * the remaining effort starts no earlier than now and the done part's end.
 * @param {{ planned: object, limits: object }[]} slots
 * @returns {Map<object, { scheduled: object[], problems: object[], remainingEarliestStart?: Temporal.Instant }>}
 */
function placeForward(state, entry, slots, now) {
    const placements = new Map();
    let previousEnd;
    for (const { planned, limits } of slots) {
        const earliestStart = latestOf([limits.earliestStart, previousEnd]);
        const failure = taskFailure(entry, planned, {
            ...limits,
            earliestStart,
        });
        if (failure) {
            placements.set(planned, failure);
            continue;
        }
        const { done, remaining, until } = limits;
        const doneTaken = takeAfter(state, earliestStart, done);
        const remainingEarliestStart = latestOf([
            doneTaken?.at(-1)?.end ?? earliestStart,
            now,
        ]);
        const remainingTaken =
            doneTaken && takeAfter(state, remainingEarliestStart, remaining);
        if (!remainingTaken) {
            placements.set(planned, noAvailableTime(entry));
            continue;
        }
        const intervals = joined(doneTaken, remainingTaken);
        placements.set(planned, {
            ...taskPlacement(state, entry, planned, intervals, until),
            remainingEarliestStart,
        });
        previousEnd = intervals.at(-1).end;
    }
    return placements;
}

/**
 * Places a task's PlannedSlots without `from`: the remaining efforts last to
 * first, each ending by its latest end and the next one's start; then those
 * starting before now or the previous one's end move forward to start there;
 * last, each done part ends where its remaining effort starts, and a fully
 * done PlannedSlot ends by its latest end and the next PlannedSlot's start.
 * @param {{ planned: object, limits: object }[]} slots
 * @returns {Map<object, { scheduled: object[], problems: object[], remainingEarliestStart?: Temporal.Instant }>}
 */
function placeBackward(state, entry, slots, now) {
    const placements = new Map();
    const placeable = [];
    for (const slot of slots) {
        const failure = taskFailure(entry, slot.planned, slot.limits);
        if (failure) placements.set(slot.planned, failure);
        else placeable.push(slot);
    }
    const remainingTaken = new Map();
    let nextStart;
    for (const { planned, limits } of [...placeable].reverse()) {
        if (limits.remaining.sign === 0) continue;
        const latestEnd = earliestOf([limits.latestEnd, nextStart]);
        const taken = takeBefore(state, latestEnd, limits.remaining);
        remainingTaken.set(planned, taken);
        nextStart = taken?.[0].start ?? nextStart;
    }
    let previousEnd = now;
    for (const { planned, limits } of placeable) {
        let taken = remainingTaken.get(planned);
        if (!taken) continue;
        if (Temporal.Instant.compare(taken[0].start, previousEnd) < 0) {
            taken = takeAfter(state, previousEnd, limits.remaining);
            remainingTaken.set(planned, taken);
        }
        previousEnd = taken?.at(-1).end ?? previousEnd;
    }
    nextStart = undefined;
    for (const { planned, limits } of [...placeable].reverse()) {
        const taken = remainingTaken.has(planned)
            ? remainingTaken.get(planned)
            : [];
        const doneEnd =
            taken?.[0]?.start ?? earliestOf([limits.latestEnd, nextStart]);
        const doneTaken = taken && takeBefore(state, doneEnd, limits.done);
        if (!doneTaken) {
            placements.set(planned, noAvailableTime(entry));
            continue;
        }
        const intervals = joined(doneTaken, taken);
        placements.set(planned, {
            ...taskPlacement(state, entry, planned, intervals, limits.until),
            remainingEarliestStart: now,
        });
        nextStart = intervals[0].start;
    }
    return placements;
}

/**
 * Places an entry's PlannedSlots one after another, see `placeForward` and
 * `placeBackward`; milestones and groups ignore now.
 * @param {(planned: object) => {
 *   earliestStart?: Temporal.Instant,
 *   latestEnd?: Temporal.Instant,
 *   until: { bound: object, instant?: Temporal.Instant }[],
 *   done: Temporal.Duration,
 *   remaining: Temporal.Duration,
 * }} limitsOf placement limits of one PlannedSlot before the sequence is
 *   applied; `until`: the resolved bounds the placement may miss
 * @returns {{
 *   scheduled: object[],
 *   problems: object[],
 *   remainingEarliestStart: Map<string, Temporal.Instant>,
 * }} `remainingEarliestStart` keyed by PlannedSlot id, for tasks
 */
function placeSequentially(state, entry, limitsOf, now) {
    const slots = entry.planned.map((planned) => ({
        planned,
        limits: limitsOf(planned),
    }));
    let placements;
    if (entry.kind !== 'task') {
        placements = new Map(
            slots.map(({ planned, limits }) => [
                planned,
                placeFixed(state, entry, planned, limits),
            ]),
        );
    } else {
        const hasFrom = ({ planned }) => planned.from.length > 0;
        placements = new Map([
            ...placeForward(state, entry, slots.filter(hasFrom), now),
            ...placeBackward(
                state,
                entry,
                slots.filter((slot) => !hasFrom(slot)),
                now,
            ),
        ]);
    }
    const ordered = entry.planned.map((planned) => placements.get(planned));
    return {
        scheduled: ordered.flatMap((placement) => placement.scheduled),
        problems: ordered.flatMap((placement) => placement.problems),
        remainingEarliestStart: new Map(
            entry.planned.map((planned) => [
                planned.id,
                placements.get(planned).remainingEarliestStart,
            ]),
        ),
    };
}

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
 * start.
 */
function propagateBackward(state, { order, members, blocked }, timing) {
    const { availability, timeZone } = state;
    const cyclic = new Set(members);

    function impose(bound, mustMeetBy, dependent) {
        const target = state.entry(bound.ref);
        if (!target || cyclic.has(target)) return;
        for (const planned of target.planned) {
            const limit = limitFromDependent(
                target,
                planned,
                mustMeetBy,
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
                targetTiming.limitingDependent = dependent;
            }
        }
    }

    for (const entry of [...order, ...blocked].reverse()) {
        let nextLatestStart;
        for (const planned of [...entry.planned].reverse()) {
            const plannedTiming = timing.get(planned.id);
            const { ownLatestEnd, dependentsLimit } = plannedTiming;
            plannedTiming.latestEnd = earliestOf([
                ownLatestEnd,
                dependentsLimit,
            ]);
            plannedTiming.latestEndSetBy = latestEndSetBy(
                plannedTiming.until,
                dependentsLimit,
                plannedTiming.limitingDependent,
            );
            if (entry.kind === 'group') {
                // Its resolved until references are its children's own ends.
                const passed = earliestOf([
                    ...planned.until.filter(isFixed),
                    dependentsLimit,
                ]);
                if (!passed) continue;
                for (const bound of references(planned.until))
                    impose(bound, passed, entry.id);
                continue;
            }
            plannedTiming.latestStart = latestStart(
                plannedTiming.remaining,
                earliestOf([plannedTiming.latestEnd, nextLatestStart]),
                availability,
                timeZone,
            );
            if (!plannedTiming.latestStart) continue;
            nextLatestStart = plannedTiming.latestStart;
            for (const bound of references(planned.from))
                impose(bound, plannedTiming.latestStart, entry.id);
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
 * Recomputes `scheduled`, `latestEnd`, `latestEndSetBy` and `slack` of every entry from
 * `planned` and `progress`, placing remaining effort no earlier than `now`,
 * which it records as `state.scheduledAt`.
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
