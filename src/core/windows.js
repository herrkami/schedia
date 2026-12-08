import {
    Temporal,
    add,
    addNanoseconds,
    durationNanoseconds,
    exactDuration,
    isExactDuration,
} from '../time/temporal_utils.js';
import { takeAfter, takeBefore } from './availability.js';
import { describeLimit, isFixed, shiftByOffset } from './limits.js';
import { SEARCH_LIMIT_YEARS, latestOf } from './propagators.js';

const isSchedulableEffort = (effort) =>
    effort.sign >= 0 && isExactDuration(effort);

/** End of `effort` in availability from `start` on. */
function effortEnd(state, start, effort) {
    if (!isSchedulableEffort(effort)) return undefined;
    const taken = takeAfter(state, start, effort);
    return taken && (taken.at(-1)?.end ?? start);
}

/** Start of `effort` in availability ending by `end`. */
function effortStart(state, end, effort) {
    if (!isSchedulableEffort(effort)) return undefined;
    const taken = takeBefore(state, end, effort);
    return taken && (taken[0]?.start ?? end);
}

/** The `direction` of `shiftByOffset` that applies a dependency's offset. */
const offsetDirection = (limit) => (limit.side === 'after' ? 1 : -1);

const carriedCause = (source) => source.latestCause;

const DAY_NANOSECONDS = 24n * 3600n * 1_000_000_000n;
// Bounds the iterations of one cycle on its own; a cycle still dropping after
// them counts as a conflict.
const MAX_CYCLE_STEPS = 10_000;

/**
 * One edge of a PlannedSlot with its window sides. `latestRules` pull its
 * latest: own limits in list order, then the rule within the entry, then the
 * earliest dependencies of other edges.
 */
const edgeNode = (entry, planned, name) => ({
    entry,
    planned,
    name,
    earliest: null,
    earliestCause: null,
    latestRules: [],
});

const offsetTimeSet = (state, limit) =>
    limit.offsetIn ? (state.timeSets.get(limit.offsetIn) ?? null) : null;

/** The edge nodes of the ordered entries, in dependency order, start before end. */
function edgeGraph(state, order) {
    const nodes = [];
    const entryEdges = new Map();
    for (const entry of order) {
        if (entry.planned.length === 0) continue;
        const plannedNodes = entry.planned.map((planned) => ({
            start: edgeNode(entry, planned, 'start'),
            end: edgeNode(entry, planned, 'end'),
        }));
        for (const { start, end } of plannedNodes) nodes.push(start, end);
        entryEdges.set(entry.id, {
            start: plannedNodes[0].start,
            end: plannedNodes.at(-1).end,
        });
        plannedNodes.forEach(({ start, end }, index) => {
            start.previousEnd = plannedNodes[index - 1]?.end;
            end.start = start;
            start.end = end;
            end.nextStart = plannedNodes[index + 1]?.start;
        });
    }
    const anchorEdge = (limit) => entryEdges.get(limit.ref)?.[limit.edge];
    for (const node of nodes) {
        for (const limit of node.planned[node.name].latest) {
            const source = isFixed(limit) ? null : anchorEdge(limit);
            if (!isFixed(limit) && !source) continue;
            node.latestRules.push({
                source,
                limit,
                holder: node,
                list: 'latest',
                timeSet: isFixed(limit) ? null : offsetTimeSet(state, limit),
                resolve: isFixed(limit)
                    ? () => limit
                    : (latest) =>
                          shiftByOffset(
                              latest,
                              limit,
                              state,
                              offsetDirection(limit),
                          ),
                cause: () => ({ limit }),
            });
        }
        if (node.name === 'start')
            node.latestRules.push({
                source: node.end,
                timeSet: state.availability,
                resolve: (latest) =>
                    effortStart(state, latest, node.planned.effort),
                cause: carriedCause,
            });
        else {
            // A task's or milestone's end is its start plus the effort. A
            // start latest this end set only rounds the end into
            // availability: skipped, so the two never form a cycle that hides
            // a conflict.
            if (node.entry.kind !== 'group')
                node.latestRules.push({
                    source: node.start,
                    timeSet: state.availability,
                    resolve: (latest) =>
                        effortEnd(state, latest, node.planned.effort),
                    applies: () => node.start.latestRule?.source !== node,
                    cause: carriedCause,
                });
            if (node.nextStart)
                node.latestRules.push({
                    source: node.nextStart,
                    timeSet: null,
                    resolve: (latest) => latest,
                    cause: carriedCause,
                });
        }
    }
    for (const node of nodes) {
        for (const limit of node.planned[node.name].earliest) {
            const target = isFixed(limit) ? null : anchorEdge(limit);
            if (!target) continue;
            target.latestRules.push({
                source: node,
                limit,
                holder: node,
                list: 'earliest',
                timeSet: offsetTimeSet(state, limit),
                resolve: (latest) =>
                    shiftByOffset(
                        latest,
                        limit,
                        state,
                        -offsetDirection(limit),
                    ),
                cause: () => ({ id: node.entry.id, edge: node.name }),
            });
        }
    }
    return { nodes, anchorEdge };
}

const raise = (node, value, cause) => {
    if (
        value &&
        (!node.earliest || Temporal.Instant.compare(value, node.earliest) > 0)
    ) {
        node.earliest = value;
        node.earliestCause = cause;
    }
};

/**
 * Applies the pushing rules in dependency order, which makes one sweep enough.
 * The first strictly latest candidate wins: own limits in list order, then
 * the previous PlannedSlot's end or the effort. A task's or milestone's end
 * then raises its start by the effort; a group's end does not follow its
 * start.
 */
function earliestPass(state, { nodes, anchorEdge }, givesWay = () => null) {
    for (const node of nodes) {
        const candidates = node.planned[node.name].earliest.map((limit) => {
            if (isFixed(limit)) return { value: limit, cause: { limit } };
            const anchored = anchorEdge(limit)?.earliest;
            const value =
                anchored &&
                shiftByOffset(anchored, limit, state, offsetDirection(limit));
            return (
                (value && givesWay(node, limit, value)) ?? {
                    value,
                    cause: { limit },
                }
            );
        });
        const inner = node.name === 'start' ? node.previousEnd : node.start;
        if (inner?.earliest) {
            const value =
                node.name === 'start'
                    ? inner.earliest
                    : effortEnd(state, inner.earliest, node.planned.effort);
            candidates.push({ value, cause: inner.earliestCause });
        }
        for (const { value, cause } of candidates) raise(node, value, cause);
        if (node.name === 'end' && node.entry.kind !== 'group' && node.earliest)
            raise(
                node.start,
                effortStart(state, node.earliest, node.planned.effort),
                node.earliestCause,
            );
    }
}

/** The instant unlimited latests start at, so shrinking cycles show. */
function horizonOf(state, nodes) {
    const base =
        latestOf(nodes.map((node) => node.earliest)) ??
        latestOf(
            nodes.flatMap((node) =>
                node.planned[node.name].latest.filter(isFixed),
            ),
        );
    return base && add(base, SEARCH_LIMIT_YEARS, 'year', state.timeZone);
}

/** `rule.resolve` of `input`, computed again only for a new input. */
function resolved(rule, input) {
    if (!rule.resolved || rule.resolved.input !== input)
        rule.resolved = { input, output: rule.resolve(input) };
    return rule.resolved.output;
}

function bestLatest(node, droppedLimits) {
    let best;
    for (const rule of node.latestRules) {
        if (droppedLimits.has(rule.limit)) continue;
        if (rule.applies && !rule.applies()) continue;
        const value = resolved(rule, rule.source?.latest);
        if (value && (!best || Temporal.Instant.compare(value, best.value) < 0))
            best = { value, rule };
    }
    return best;
}

/**
 * The rules of the cycle that `node`'s keeps-dropping latest descends from,
 * the first one's source being the last one's target.
 * @returns {object[] | undefined} undefined if the rules lead to no cycle
 */
function cycleBehind(node, nodeCount) {
    for (let step = 0; step < nodeCount; step++) {
        node = node.latestRule?.source;
        if (!node) return undefined;
    }
    const rules = [];
    let current = node;
    do {
        rules.push(current.latestRule);
        current = current.latestRule.source;
    } while (current !== node);
    return rules.reverse();
}

/**
 * How far a cycle's latest may drop on its own before it is a conflict: one
 * period of its TimeSets plus a day for DST, nothing for calendar time only,
 * SEARCH_LIMIT_YEARS for a TimeSet without a period.
 */
function cycleFloor(state, cycle, latest) {
    let longest = 0n;
    for (const { timeSet } of cycle) {
        if (!timeSet) continue;
        const period = timeSet.period;
        if (!period)
            return add(latest, -SEARCH_LIMIT_YEARS, 'year', state.timeZone);
        const nanoseconds = durationNanoseconds(exactDuration(period));
        if (nanoseconds > longest) longest = nanoseconds;
    }
    const margin = longest > 0n ? DAY_NANOSECONDS : 0n;
    return addNanoseconds(latest, -(longest + margin));
}

/**
 * The latest a cycle settles at when its rules are applied on their own from
 * its first source's latest, or undefined if it keeps dropping. With periodic
 * TimeSets a cycle that settles does so within one period, as its rules then
 * commute with a shift by that period.
 */
function settledLatest(state, cycle) {
    let latest = cycle[0].source.latest;
    const floor = cycleFloor(state, cycle, latest);
    for (let step = 0; step < MAX_CYCLE_STEPS; step++) {
        const next = cycle.reduce(
            (value, rule) => value && rule.resolve(value),
            latest,
        );
        if (!next || Temporal.Instant.compare(next, latest) >= 0) return latest;
        if (Temporal.Instant.compare(next, floor) < 0) return undefined;
        latest = next;
    }
    return undefined;
}

/**
 * Applies the pulling rules in sweeps until no latest drops. A latest that
 * drops more often than there are edges + 1 lies behind a cycle; the cycle
 * is a conflict unless it settles on its own, then its latest is set to
 * where it settles and the counting starts over. After as many settled
 * cycles as there are edges, the next counts as a conflict.
 * @returns {object[] | undefined} the rules of a conflict cycle
 */
function latestPass(state, nodes, horizon, droppedLimits) {
    for (const node of nodes) {
        Object.assign(node, {
            latest: horizon,
            latestCause: null,
            latestFromHorizon: true,
            latestRule: null,
            latestDrops: 0,
        });
    }
    const dropCap = nodes.length + 1;
    let settledCycles = 0;
    const reversed = nodes.toReversed();
    for (let changed = true; changed;) {
        changed = false;
        for (const node of reversed) {
            const best = bestLatest(node, droppedLimits);
            if (!best) continue;
            if (
                node.latestRule &&
                Temporal.Instant.compare(best.value, node.latest) >= 0
            )
                continue;
            const { value, rule } = best;
            node.latest = value;
            node.latestCause = rule.cause(rule.source);
            node.latestFromHorizon = rule.source?.latestFromHorizon ?? false;
            node.latestRule = rule;
            node.latestDrops++;
            changed = true;
            if (node.latestDrops <= dropCap) continue;
            const cycle = cycleBehind(node, nodes.length);
            if (!cycle) return undefined;
            const settled =
                settledCycles < nodes.length && settledLatest(state, cycle);
            if (!settled) return cycle;
            settledCycles++;
            cycle[0].source.latest = settled;
            for (const each of nodes) each.latestDrops = 0;
        }
    }
    return undefined;
}

function conflictProblem(state, cycle) {
    const ids = [...new Set(cycle.map((rule) => rule.source.entry.id))];
    const rules = cycle.filter((rule) => rule.limit);
    const described = rules.map(
        ({ holder, list, limit }) =>
            `${holder.entry.id}.${holder.name}.${list} ${describeLimit(limit, state.timeZone)}`,
    );
    return {
        code: 'conflict',
        message: `limits conflict: ${described.join(', ')}`,
        ids,
        limits: rules.map((rule) => rule.limit),
    };
}

const sideOf = (node) => {
    const limited = node.latestFromHorizon === false;
    return {
        earliest: node.earliest,
        latest: limited ? node.latest : null,
        earliestCause: node.earliestCause,
        latestCause: limited ? node.latestCause : null,
    };
};

/**
 * The windows of `entries` from their own times and efforts alone, by
 * PlannedSlot id; only for entries with own times and dependencies.
 * @returns {Map<string, { start: object, end: object }>}
 */
export function ownWindowsOf(state, entries) {
    const ownOnly = (edge) => ({
        earliest: edge.earliest.filter(isFixed),
        latest: edge.latest.filter(isFixed),
    });
    const owners = entries
        .filter((entry) => {
            const limits = entry.planned.flatMap(({ start, end }) => [
                ...start.earliest,
                ...start.latest,
                ...end.earliest,
                ...end.latest,
            ]);
            return limits.some(isFixed) && !limits.every(isFixed);
        })
        .map((entry) => ({
            ...entry,
            planned: entry.planned.map((planned) => ({
                ...planned,
                start: ownOnly(planned.start),
                end: ownOnly(planned.end),
            })),
        }));
    return computeWindows(state, { order: owners }, 'resolve').windows;
}

/**
 * The window of every PlannedSlot of the entries in `sequence.order`, with
 * `sequence` from `state.order()`; cycle members and blocked entries get
 * none. An earliest pass with the pushing rules, then latest
 * passes with the pulling rules until no conflict cycle remains. Conflict
 * policy A: the `latest` dependencies of a conflict cycle are dropped.
 * Under `conflicts` `'flag'` an `earliest` dependency that would push an
 * edge past its own window (`ownWindows`) gives way first: it pushes only
 * up to the own latest, pulls nothing, and joins `givenWay` and
 * `droppedLimits`.
 * @returns {{ windows: Map<string, { start: object, end: object }>, droppedLimits: Set<object>, givenWay: Set<object>, ownWindows: Map<string, { start: object, end: object }> | null, problems: object[] }}
 */
export function computeWindows(state, sequence, conflicts = state.conflicts) {
    const graph = edgeGraph(state, sequence.order);
    const { nodes } = graph;
    const flag = conflicts === 'flag';
    const ownWindows = flag ? ownWindowsOf(state, sequence.order) : null;
    const givenWay = new Set();
    // The own latest and its cause, for a dependency pushing past it.
    const givesWay = (node, limit, value) => {
        const own = ownWindows.get(node.planned.id)?.[node.name];
        if (!own?.latest || Temporal.Instant.compare(value, own.latest) <= 0)
            return null;
        givenWay.add(limit);
        return { value: own.latest, cause: own.latestCause };
    };
    earliestPass(state, graph, flag ? givesWay : undefined);
    const droppedLimits = new Set(givenWay);
    const problems = [];
    const horizon = horizonOf(state, nodes);
    while (horizon) {
        const cycle = latestPass(state, nodes, horizon, droppedLimits);
        if (!cycle) break;
        problems.push(conflictProblem(state, cycle));
        const dropping = cycle.filter((rule) => rule.list === 'latest');
        if (dropping.length === 0) break;
        for (const rule of dropping) droppedLimits.add(rule.limit);
    }
    const windows = new Map();
    for (let index = 0; index < nodes.length; index += 2) {
        const [start, end] = [nodes[index], nodes[index + 1]];
        windows.set(start.planned.id, {
            start: sideOf(start),
            end: sideOf(end),
        });
    }
    return { windows, droppedLimits, givenWay, ownWindows, problems };
}
