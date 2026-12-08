import {
    Temporal,
    formatEffort,
    isExactDuration,
    tryParseDuration,
} from '../time/temporal_utils.js';
import { formatLimit, parseLimit } from './values.js';

const KINDS = ['task', 'group', 'milestone'];
const ID_RULE = /^[A-Za-z0-9_-]+$/;
const isEffortless = (kind) => kind !== 'task';
const PLANNED_SLOT_KEYS = ['effort', 'start', 'end'];
const EDGES = ['start', 'end'];
const EDGE_SPEC_KEYS = ['earliest', 'latest', 'at'];
const RETIRED_KEYS = {
    from: 'use start: { earliest }',
    until: 'use end: { latest }',
};

const problem = (code, message, ids = []) => ({ code, message, ids });
const invalid = (id, message) =>
    problem('invalid-spec', message, id ? [id] : []);
const asList = (value) =>
    value === undefined ? [] : Array.isArray(value) ? value : [value];
const unwrapSingle = (list) => (list.length === 1 ? list[0] : list);

function retiredKeyProblem(id, spec) {
    const key = Object.keys(RETIRED_KEYS).find((k) => spec[k] !== undefined);
    return (
        key && invalid(id, `${key}: no longer supported, ${RETIRED_KEYS[key]}`)
    );
}

function parseLimits(id, field, value, timeZone) {
    const limits = [];
    for (const item of asList(value)) {
        const limit = parseLimit(item, timeZone);
        if (!limit) {
            return {
                problem: invalid(
                    id,
                    `${field}: invalid value ${JSON.stringify(item)}`,
                ),
            };
        }
        if (!(limit instanceof Temporal.Instant) && !ID_RULE.test(limit.ref)) {
            return {
                problem: invalid(
                    id,
                    `${field}: invalid anchor id ${limit.ref}`,
                ),
            };
        }
        limits.push(limit);
    }
    return { limits };
}

/** `{ earliest?, latest? }` or `{ at }`, each one limit or a list. */
function parseEdge(id, edge, edgeSpec, timeZone) {
    if (edgeSpec === undefined) return { edge: { earliest: [], latest: [] } };
    if (
        edgeSpec === null ||
        typeof edgeSpec !== 'object' ||
        Array.isArray(edgeSpec)
    ) {
        return {
            problem: invalid(
                id,
                `${edge}: must be { earliest, latest } or { at }`,
            ),
        };
    }
    const unknown = Object.keys(edgeSpec).find(
        (key) => !EDGE_SPEC_KEYS.includes(key),
    );
    if (unknown) {
        return { problem: invalid(id, `${edge}: unknown field ${unknown}`) };
    }
    if (
        edgeSpec.at !== undefined &&
        (edgeSpec.earliest !== undefined || edgeSpec.latest !== undefined)
    ) {
        return {
            problem: invalid(id, `${edge}: at excludes earliest and latest`),
        };
    }
    const parsed = {};
    for (const side of ['earliest', 'latest']) {
        const value = edgeSpec.at ?? edgeSpec[side];
        const field = `${edge}.${edgeSpec.at === undefined ? side : 'at'}`;
        const limits = parseLimits(id, field, value, timeZone);
        if (limits.problem) return limits;
        parsed[side] = limits.limits;
    }
    return { edge: parsed };
}

const hasLimit = (edge) => edge.earliest.length > 0 || edge.latest.length > 0;

function parseEffort(id, value) {
    const effort = tryParseDuration(value);
    if (!effort)
        return { problem: invalid(id, `effort: invalid value ${value}`) };
    if (!isExactDuration(effort)) {
        return {
            problem: invalid(
                id,
                'effort: years and months have no fixed length',
            ),
        };
    }
    if (effort.sign <= 0) {
        return { problem: invalid(id, 'effort: must be positive') };
    }
    return { effort };
}

function parsePlannedSlot(id, kind, index, plannedSpec, timeZone) {
    const retired = retiredKeyProblem(id, plannedSpec);
    if (retired) return { problem: retired };
    let effort = new Temporal.Duration();
    if (isEffortless(kind)) {
        if (plannedSpec.effort !== undefined) {
            return {
                problem: invalid(id, `effort: not allowed for a ${kind}`),
            };
        }
    } else {
        const parsed = parseEffort(id, plannedSpec.effort);
        if (parsed.problem) return parsed;
        effort = parsed.effort;
    }
    const edges = {};
    for (const edge of EDGES) {
        const parsed = parseEdge(id, edge, plannedSpec[edge], timeZone);
        if (parsed.problem) return parsed;
        edges[edge] = parsed.edge;
    }
    const missing =
        kind === 'group'
            ? !hasLimit(edges.start) || !hasLimit(edges.end)
            : !hasLimit(edges.start) && !hasLimit(edges.end);
    if (missing) {
        const needs =
            kind === 'group' ? 'limits on start and end' : 'at least one limit';
        return {
            problem: problem('missing-limit', `${id} needs ${needs}`, [id]),
        };
    }
    return { planned: { id: `${id}#${index}`, effort, ...edges } };
}

const PLACEMENT_FORM = /^([+-])\s*(\S.*)$/;

/** `'+2d'` / `'-2d'` to `{ sign, duration }`; null when absent or zero. */
function parsePlacement(id, kind, value) {
    if (value === undefined) return { placement: null };
    if (kind === 'group') {
        return { problem: invalid(id, 'placement: not allowed for a group') };
    }
    const match = typeof value === 'string' && PLACEMENT_FORM.exec(value);
    const duration = match && tryParseDuration(match[2]);
    if (!duration || duration.sign < 0) {
        return {
            problem: invalid(
                id,
                `placement: invalid value ${JSON.stringify(value)}`,
            ),
        };
    }
    if (!isExactDuration(duration)) {
        return {
            problem: invalid(
                id,
                'placement: years and months have no fixed length',
            ),
        };
    }
    if (duration.sign === 0) return { placement: null };
    return { placement: { sign: match[1] === '+' ? 1 : -1, duration } };
}

const formatPlacement = ({ sign, duration }) =>
    `${sign > 0 ? '+' : '-'}${formatEffort(duration)}`;

/** @returns {{entry: object}|{problem: object}} */
export function parseEntry(spec, timeZone) {
    if (spec === null || typeof spec !== 'object') {
        return { problem: invalid(null, 'entry: not an object') };
    }
    const id = typeof spec.id === 'number' ? String(spec.id) : spec.id;
    if (typeof id !== 'string' || id === '') {
        return { problem: invalid(null, 'id: missing or empty') };
    }
    if (!ID_RULE.test(id)) {
        return {
            problem: invalid(id, 'id: only letters, digits, _ and - allowed'),
        };
    }
    const kind = spec.kind ?? 'task';
    if (!KINDS.includes(kind)) {
        return { problem: invalid(id, `kind: unknown kind ${kind}`) };
    }
    const progress = spec.progress ?? 0;
    if (typeof progress !== 'number' || !(progress >= 0 && progress <= 100)) {
        return { problem: invalid(id, 'progress: must be a number in 0-100') };
    }

    const display = spec.display === undefined ? {} : spec.display;
    if (
        display === null ||
        typeof display !== 'object' ||
        Array.isArray(display)
    ) {
        return { problem: invalid(id, 'display: must be an object') };
    }

    const retired = retiredKeyProblem(id, spec);
    if (retired) return { problem: retired };

    const { placement, problem: placementProblem } = parsePlacement(
        id,
        kind,
        spec.placement,
    );
    if (placementProblem) return { problem: placementProblem };

    let plannedSpecs;
    if (spec.planned !== undefined) {
        if (PLANNED_SLOT_KEYS.some((key) => spec[key] !== undefined)) {
            return {
                problem: invalid(
                    id,
                    'planned: cannot be combined with effort, start or end',
                ),
            };
        }
        if (!Array.isArray(spec.planned) || spec.planned.length === 0) {
            return {
                problem: invalid(id, 'planned: must be a non-empty list'),
            };
        }
        plannedSpecs = spec.planned;
    } else {
        plannedSpecs = [spec];
    }

    if (isEffortless(kind) && plannedSpecs.length !== 1) {
        return {
            problem: invalid(
                id,
                `planned: a ${kind} needs exactly one PlannedSlot`,
            ),
        };
    }
    const planned = [];
    for (const [index, plannedSpec] of plannedSpecs.entries()) {
        const parsed = parsePlannedSlot(
            id,
            kind,
            index,
            plannedSpec ?? {},
            timeZone,
        );
        if (parsed.problem) return parsed;
        planned.push(parsed.planned);
    }
    return {
        entry: {
            id,
            name: spec.name ?? id,
            kind,
            planned,
            placement,
            scheduled: [],
            window: null,
            resolvedLimits: null,
            progress,
            display: { ...display },
        },
    };
}

const formatLimits = (limits, timeZone) =>
    unwrapSingle(limits.map((limit) => formatLimit(limit, timeZone)));

/** `{ at }` when earliest and latest are the same limits. */
function formatEdge(edge, timeZone) {
    const earliest = formatLimits(edge.earliest, timeZone);
    const latest = formatLimits(edge.latest, timeZone);
    if (
        edge.earliest.length > 0 &&
        JSON.stringify(earliest) === JSON.stringify(latest)
    ) {
        return { at: earliest };
    }
    const spec = {};
    if (edge.earliest.length > 0) spec.earliest = earliest;
    if (edge.latest.length > 0) spec.latest = latest;
    return spec;
}

function formatPlannedSlot(planned, kind, timeZone) {
    const spec = isEffortless(kind)
        ? {}
        : { effort: formatEffort(planned.effort) };
    for (const edge of EDGES) {
        if (hasLimit(planned[edge])) {
            spec[edge] = formatEdge(planned[edge], timeZone);
        }
    }
    return spec;
}

/**
 * The first problem with an offset `in` a TimeSet that `timeSets` lacks.
 * @returns {object|null}
 */
export function unknownTimeSetProblem(entry, timeSets) {
    for (const planned of entry.planned) {
        for (const edge of EDGES) {
            for (const limit of [
                ...planned[edge].earliest,
                ...planned[edge].latest,
            ]) {
                if (limit.offsetIn && !timeSets.has(limit.offsetIn)) {
                    return problem(
                        'unknown-time-set',
                        `${entry.id}: unknown time set ${limit.offsetIn}`,
                        [entry.id],
                    );
                }
            }
        }
    }
    return null;
}

export function formatEntry(entry, timeZone) {
    const spec = { id: entry.id };
    if (entry.name !== entry.id) spec.name = entry.name;
    if (entry.kind !== 'task') spec.kind = entry.kind;
    const plannedSpecs = entry.planned.map((planned) =>
        formatPlannedSlot(planned, entry.kind, timeZone),
    );
    if (plannedSpecs.length === 1) Object.assign(spec, plannedSpecs[0]);
    else spec.planned = plannedSpecs;
    if (entry.placement) spec.placement = formatPlacement(entry.placement);
    if (entry.progress !== 0) spec.progress = entry.progress;
    if (Object.keys(entry.display).length > 0)
        spec.display = { ...entry.display };
    return spec;
}
