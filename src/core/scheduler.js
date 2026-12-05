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

const isFixed = (bound) => bound instanceof Temporal.Instant;
const references = (bounds) => bounds.filter((bound) => !isFixed(bound));

const sameInstant = (a, b) => (a && b ? a.equals(b) : a === b);
const exactNanoseconds = (duration) =>
    durationNanoseconds(exactDuration(duration));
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

/**
 * Places one PlannedSlot by its entry's kind: a task with `from` as early as
 * possible, a task without `from` as late as possible before `latestEnd`.
 * @param {import('./state.js').State} state
 * @param {{
 *   earliestStart?: Temporal.Instant,
 *   latestEnd?: Temporal.Instant,
 *   until: { bound: object, instant?: Temporal.Instant }[],
 * }} limits `until`: the resolved bounds a placement from `from` may miss
 * @returns {{ scheduled: object[], problems: object[] }}
 */
function placePlanned(state, entry, planned, limits) {
    const failed = (code, message) => ({
        scheduled: [],
        problems: [{ code, message, ids: [entry.id] }],
    });
    const scheduledSlot = (start, end) => ({
        planned: planned.id,
        start,
        end,
    });
    const { earliestStart: start, latestEnd, until } = limits;
    const hasFrom = planned.from.length > 0;

    if (entry.kind === 'group') {
        if (!start || !latestEnd)
            return failed(
                'missing-bound',
                `${entry.id} needs a usable from and until bound`,
            );
        if (Temporal.Instant.compare(latestEnd, start) < 0)
            return failed('empty-group', `${entry.id} ends before it starts`);
        return { scheduled: [scheduledSlot(start, latestEnd)], problems: [] };
    }
    if (hasFrom ? !start : !latestEnd)
        return failed(
            'missing-bound',
            `${entry.id} has no usable ${hasFrom ? 'from' : 'until'} bound`,
        );
    if (entry.kind === 'milestone') {
        const instant = start ?? latestEnd;
        return {
            scheduled: [scheduledSlot(instant, instant)],
            problems: hasFrom ? lateProblems(state, entry, instant, until) : [],
        };
    }
    if (planned.effort.sign <= 0)
        return failed(
            'non-positive-effort',
            `${entry.id} needs a positive effort`,
        );
    if (!isExactDuration(planned.effort))
        return failed(
            'non-exact-effort',
            `${entry.id} has an effort in months or years`,
        );
    const { availability, timeZone } = state;
    const taken = hasFrom
        ? availability.take(
              start,
              planned.effort,
              add(start, SEARCH_LIMIT_YEARS, 'year', timeZone),
          )
        : availability.takeBefore(
              latestEnd,
              planned.effort,
              add(latestEnd, -SEARCH_LIMIT_YEARS, 'year', timeZone),
          );
    if (!taken)
        return failed(
            'no-available-time',
            `${entry.id} finds no available time within ${SEARCH_LIMIT_YEARS} years`,
        );
    return {
        scheduled: taken.map((interval) =>
            scheduledSlot(interval.start, interval.end),
        ),
        problems: hasFrom
            ? lateProblems(state, entry, taken.at(-1).end, until)
            : [],
    };
}

/**
 * Places an entry's PlannedSlots one after another: those with `from` first
 * to last, none starting before the previous one ends; those without `from`
 * last to first, none ending after the next one starts.
 * @param {(planned: object) => object} limitsOf placement limits of one
 *   PlannedSlot before the sequence is applied
 * @returns {{ scheduled: object[], problems: object[] }}
 */
function placeSequentially(state, entry, limitsOf) {
    const placements = new Map();
    const lastEnd = (placement) => placement?.scheduled.at(-1)?.end;
    const firstStart = (placement) => placement?.scheduled[0]?.start;
    let previous;
    for (const planned of entry.planned) {
        if (planned.from.length === 0) continue;
        const limits = limitsOf(planned);
        const earliestStart = latestOf([
            limits.earliestStart,
            lastEnd(previous),
        ]);
        previous = placePlanned(state, entry, planned, {
            ...limits,
            earliestStart,
        });
        placements.set(planned, previous);
    }
    let next;
    for (const planned of [...entry.planned].reverse()) {
        if (planned.from.length > 0) continue;
        const limits = limitsOf(planned);
        const latestEnd = earliestOf([limits.latestEnd, firstStart(next)]);
        next = placePlanned(state, entry, planned, { ...limits, latestEnd });
        placements.set(planned, next);
    }
    const ordered = entry.planned.map((planned) => placements.get(planned));
    return {
        scheduled: ordered.flatMap((placement) => placement.scheduled),
        problems: ordered.flatMap((placement) => placement.problems),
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
 * Phase 1: per PlannedSlot its earliest start and own latest end, placing
 * each against its own bounds so that dependents can resolve.
 * @returns {Map<string, object>} timing keyed by PlannedSlot id
 */
function scheduleForward(state, sequence, problems) {
    const timing = new Map();
    const resolver = boundResolver(state, problems);
    inReferenceOrder(sequence, resolver, (entry) => {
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
            });
        }
        entry.scheduled = placeSequentially(state, entry, (planned) =>
            timing.get(planned.id),
        ).scheduled;
    });
    return timing;
}

/**
 * Phase 2, in reverse reference order: each PlannedSlot's latest end
 * including the limits its dependents impose, and its latest start.
 */
function propagateBackward(state, { order, members, blocked }, timing) {
    const { availability, timeZone } = state;
    const cyclic = new Set(members);

    function impose(bound, mustMeetBy) {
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
            targetTiming.dependentsLimit = earliestOf([
                targetTiming.dependentsLimit,
                limit,
            ]);
        }
    }

    for (const entry of [...order, ...blocked].reverse()) {
        for (const planned of entry.planned) {
            const plannedTiming = timing.get(planned.id);
            const { ownLatestEnd, dependentsLimit } = plannedTiming;
            plannedTiming.latestEnd = earliestOf([
                ownLatestEnd,
                dependentsLimit,
            ]);
            if (entry.kind === 'group') {
                // Its resolved until references are its children's own ends.
                const passed = earliestOf([
                    ...planned.until.filter(isFixed),
                    dependentsLimit,
                ]);
                if (!passed) continue;
                for (const bound of references(planned.until))
                    impose(bound, passed);
            } else if (planned.from.length > 0) {
                plannedTiming.latestStart = latestStart(
                    planned,
                    plannedTiming.latestEnd,
                    availability,
                    timeZone,
                );
                if (!plannedTiming.latestStart) continue;
                for (const bound of references(planned.from))
                    impose(bound, plannedTiming.latestStart);
            }
        }
    }
}

/**
 * Phase 3: entries without `from` at their full latest end, the others from
 * their re-resolved `from` bounds; groups span their re-resolved bounds.
 */
function placeFinal(state, sequence, timing, problems) {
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
                latestEnd = earliestOf(resolveAll(planned.until));
                plannedTiming.latestEnd = earliestOf([
                    latestEnd,
                    plannedTiming.dependentsLimit,
                ]);
            } else if (plannedTiming.ownLatestEnd) {
                latestEnd = plannedTiming.latestEnd;
            }
            finalLimits.set(planned, {
                earliestStart: plannedTiming.earliestStart,
                latestEnd,
                until: plannedTiming.until,
            });
        }
        const placement = placeSequentially(state, entry, (planned) =>
            finalLimits.get(planned),
        );
        entry.scheduled = placement.scheduled;
        problems.push(...placement.problems);
    });
}

function slackOf(state, entry, timing) {
    if (entry.kind === 'group') return null;
    return entry.planned
        .map((planned) => {
            const plannedTiming = timing.get(planned.id);
            return slackBetween(
                plannedTiming.earliestStart,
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
 * Recomputes `scheduled`, `latestEnd` and `slack` of every entry from
 * `planned`.
 * @param {import('./state.js').State} state
 * @returns {{ changed: Set<string>, problems: object[] }}
 */
export function schedule(state) {
    const before = state.entries.map((entry) => ({
        entry,
        scheduled: entry.scheduled,
        latestEnd: entry.latestEnd ?? null,
        slack: entry.slack ?? null,
    }));
    const sequence = state.order();
    const problems = [];
    const timing = scheduleForward(state, sequence, problems);
    const { members } = sequence;
    if (members.length > 0) {
        problems.push({
            code: 'cycle',
            message: `circular references among ${members.map((e) => e.id).join(', ')}`,
            ids: members.map((e) => e.id),
        });
    }
    propagateBackward(state, sequence, timing);
    placeFinal(state, sequence, timing, problems);

    const cyclic = new Set(members);
    for (const entry of state.entries) {
        const isPlaced = !cyclic.has(entry) && entry.scheduled.length > 0;
        entry.latestEnd = isPlaced
            ? (timing.get(entry.planned.at(-1).id).latestEnd ?? null)
            : null;
        entry.slack = isPlaced ? slackOf(state, entry, timing) : null;
    }
    const changed = new Set(
        before
            .filter(
                ({ entry, scheduled, latestEnd, slack }) =>
                    !sameScheduled(entry.scheduled, scheduled) ||
                    !sameInstant(entry.latestEnd, latestEnd) ||
                    !sameDuration(entry.slack, slack),
            )
            .map(({ entry }) => entry.id),
    );
    return { changed, problems };
}
