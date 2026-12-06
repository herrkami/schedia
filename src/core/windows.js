import { Temporal, add, isExactDuration } from '../time/temporal_utils.js';
import { describeLimit, isFixed, shiftByGap } from './limits.js';
import { takeAfter, takeBefore } from './placement.js';
import { SEARCH_LIMIT_YEARS, latestOf } from './propagators.js';

const isPlaceableEffort = (effort) =>
    effort.sign >= 0 && isExactDuration(effort);

/** End of `effort` in availability from `start` on. */
function effortEnd(state, start, effort) {
    if (!isPlaceableEffort(effort)) return undefined;
    const taken = takeAfter(state, start, effort);
    return taken && (taken.at(-1)?.end ?? start);
}

/** Start of `effort` in availability ending by `end`. */
function effortStart(state, end, effort) {
    if (!isPlaceableEffort(effort)) return undefined;
    const taken = takeBefore(state, end, effort);
    return taken && (taken[0]?.start ?? end);
}

const direction = (limit) => (limit.side === 'after' ? 1 : -1);

/**
 * One edge of a PlannedSlot with its window sides. `latestRules` pull its
 * latest: own limits in list order, then the rule within the entry, then the
 * earliest anchors of other edges.
 */
const edgeNode = (entry, planned, name) => ({
    entry,
    planned,
    name,
    earliest: null,
    earliestCause: null,
    latestRules: [],
});

/** The edge nodes of the ordered entries, in anchor order, start before end. */
function edgeGraph(state, order) {
    const nodes = [];
    const entryEdges = new Map();
    for (const entry of order) {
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
                resolve: isFixed(limit)
                    ? () => limit
                    : (latest) =>
                          shiftByGap(latest, limit, state, direction(limit)),
                cause: () => ({ limit }),
            });
        }
        const carried = (source) => source.latestCause;
        if (node.name === 'start')
            node.latestRules.push({
                source: node.end,
                resolve: (latest) =>
                    effortStart(state, latest, node.planned.effort),
                cause: carried,
            });
        else if (node.nextStart)
            node.latestRules.push({
                source: node.nextStart,
                resolve: (latest) => latest,
                cause: carried,
            });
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
                resolve: (latest) =>
                    shiftByGap(latest, limit, state, -direction(limit)),
                cause: () => ({ id: node.entry.id, edge: node.name }),
            });
        }
    }
    return { nodes, anchorEdge };
}

/**
 * Applies the pushing rules in anchor order, which makes one sweep enough.
 * The first strictly latest candidate wins: own limits in list order, then
 * the previous PlannedSlot's end or the effort.
 */
function earliestPass(state, { nodes, anchorEdge }) {
    for (const node of nodes) {
        const candidates = node.planned[node.name].earliest.map((limit) => {
            if (isFixed(limit)) return { value: limit, cause: { limit } };
            const anchored = anchorEdge(limit)?.earliest;
            const value =
                anchored &&
                shiftByGap(anchored, limit, state, direction(limit));
            return { value, cause: { limit } };
        });
        const inner = node.name === 'start' ? node.previousEnd : node.start;
        if (inner?.earliest) {
            const value =
                node.name === 'start'
                    ? inner.earliest
                    : effortEnd(state, inner.earliest, node.planned.effort);
            candidates.push({ value, cause: inner.earliestCause });
        }
        for (const { value, cause } of candidates) {
            if (
                value &&
                (!node.earliest ||
                    Temporal.Instant.compare(value, node.earliest) > 0)
            ) {
                node.earliest = value;
                node.earliestCause = cause;
            }
        }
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

function bestLatest(node, droppedLimits) {
    let best;
    for (const rule of node.latestRules) {
        if (rule.list === 'latest' && droppedLimits.has(rule.limit)) continue;
        const value = rule.resolve(rule.source?.latest);
        if (value && (!best || Temporal.Instant.compare(value, best.value) < 0))
            best = { value, rule };
    }
    return best;
}

/** The rules of the cycle that `node`'s keeps-dropping latest descends from. */
function cycleBehind(node, nodeCount) {
    for (let step = 0; step < nodeCount; step++) {
        node = node.latestRule?.source;
        if (!node) return [];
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
 * Applies the pulling rules in sweeps until no latest drops. A latest that
 * drops more often than there are edges + 1 lies behind a conflict cycle.
 * @returns {object[] | undefined} the rules of a conflict cycle
 */
function latestPass(nodes, horizon, droppedLimits) {
    for (const node of nodes) {
        Object.assign(node, {
            latest: horizon,
            latestCause: null,
            latestFromHorizon: true,
            latestRule: null,
            latestUpdates: 0,
        });
    }
    const updateCap = nodes.length + 1;
    const reversed = nodes.toReversed();
    for (let changed = true; changed;) {
        changed = false;
        for (const node of reversed) {
            const best = bestLatest(node, droppedLimits);
            if (!best) continue;
            if (
                node.latestUpdates > 0 &&
                Temporal.Instant.compare(best.value, node.latest) >= 0
            )
                continue;
            const { value, rule } = best;
            node.latest = value;
            node.latestCause = rule.cause(rule.source);
            node.latestFromHorizon = rule.source?.latestFromHorizon ?? false;
            node.latestRule = rule;
            node.latestUpdates++;
            changed = true;
            if (node.latestUpdates > updateCap)
                return cycleBehind(node, nodes.length);
        }
    }
    return undefined;
}

function conflictProblem(state, cycle) {
    const ids = [...new Set(cycle.map((rule) => rule.source.entry.id))];
    const limits = cycle
        .filter((rule) => rule.limit)
        .map(
            ({ holder, list, limit }) =>
                `${holder.entry.id}.${holder.name}.${list} ${describeLimit(limit, state.timeZone)}`,
        );
    return {
        code: 'conflict',
        message: `limits conflict: ${limits.join(', ')}`,
        ids,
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
 * The window of every PlannedSlot of the ordered entries of `sequence`
 * (`state.order()`): an earliest pass with the pushing rules, then latest
 * passes with the pulling rules until no conflict cycle remains. Conflict
 * policy A: the `latest` anchors of a conflict cycle are dropped.
 * @returns {{ windows: Map<string, { start: object, end: object }>, droppedLimits: Set<object>, problems: object[] }}
 */
export function computeWindows(state, sequence) {
    const graph = edgeGraph(state, sequence.order);
    const { nodes } = graph;
    earliestPass(state, graph);
    const droppedLimits = new Set();
    const problems = [];
    const horizon = horizonOf(state, nodes);
    while (horizon) {
        const cycle = latestPass(nodes, horizon, droppedLimits);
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
    return { windows, droppedLimits, problems };
}
