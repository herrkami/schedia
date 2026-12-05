import {
    Temporal,
    isExactDuration,
    tryParseDuration,
} from '../time/temporal_utils.js';
import { formatEffort } from '../time/temporal_utils.js';
import { formatBound, parseBound } from './values.js';

const KINDS = ['task', 'group', 'milestone'];
const ID_RULE = /^[A-Za-z0-9_-]+$/;
const isEffortless = (kind) => kind !== 'task';
const PLANNED_SLOT_KEYS = ['effort', 'from', 'until'];

const problem = (code, message, ids = []) => ({ code, message, ids });
const invalid = (id, message) =>
    problem('invalid-spec', message, id ? [id] : []);
const asList = (value) =>
    value === undefined ? [] : Array.isArray(value) ? value : [value];
const unwrapSingle = (list) => (list.length === 1 ? list[0] : list);

function parseBounds(id, field, value, timeZone) {
    const bounds = [];
    for (const item of asList(value)) {
        const bound = parseBound(item, timeZone);
        if (!bound) {
            return { problem: invalid(id, `${field}: invalid value ${item}`) };
        }
        if (!(bound instanceof Temporal.Instant) && !ID_RULE.test(bound.ref)) {
            return {
                problem: invalid(
                    id,
                    `${field}: invalid reference id ${bound.ref}`,
                ),
            };
        }
        bounds.push(bound);
    }
    return { bounds };
}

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
    const from = parseBounds(id, 'from', plannedSpec.from, timeZone);
    if (from.problem) return from;
    const until = parseBounds(id, 'until', plannedSpec.until, timeZone);
    if (until.problem) return until;
    const missing =
        kind === 'group'
            ? from.bounds.length === 0 || until.bounds.length === 0
            : from.bounds.length === 0 && until.bounds.length === 0;
    if (missing) {
        const needs =
            kind === 'group' ? 'a from and an until' : 'a from or an until';
        return {
            problem: problem('missing-bound', `${id} needs ${needs} bound`, [
                id,
            ]),
        };
    }
    return {
        planned: {
            id: `${id}#${index}`,
            effort,
            from: from.bounds,
            until: until.bounds,
        },
    };
}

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

    let plannedSpecs;
    if (spec.planned !== undefined) {
        if (PLANNED_SLOT_KEYS.some((key) => spec[key] !== undefined)) {
            return {
                problem: invalid(
                    id,
                    'planned: cannot be combined with effort, from or until',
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
            scheduled: [],
            latestEnd: null,
            slack: null,
            progress,
            display: { ...display },
        },
    };
}

function formatPlannedSlot(planned, kind, timeZone) {
    const spec = isEffortless(kind)
        ? {}
        : { effort: formatEffort(planned.effort) };
    if (planned.from.length > 0) {
        spec.from = unwrapSingle(
            planned.from.map((bound) => formatBound(bound, timeZone)),
        );
    }
    if (planned.until.length > 0) {
        spec.until = unwrapSingle(
            planned.until.map((bound) => formatBound(bound, timeZone)),
        );
    }
    return spec;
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
    if (entry.progress !== 0) spec.progress = entry.progress;
    if (Object.keys(entry.display).length > 0)
        spec.display = { ...entry.display };
    return spec;
}
