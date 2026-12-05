import {
    Temporal,
    isExactDuration,
    tryParseDuration,
} from '../time/temporal_utils.js';
import { formatBound, formatEffort, parseBound } from './values.js';

const KINDS = ['task'];
const SLOT_KEYS = ['effort', 'from', 'until'];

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
        bounds.push(bound);
    }
    return { bounds };
}

function parseSlot(id, index, slotSpec, timeZone) {
    const effort = tryParseDuration(slotSpec.effort);
    if (!effort) {
        return {
            problem: invalid(id, `effort: invalid value ${slotSpec.effort}`),
        };
    }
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
    const from = parseBounds(id, 'from', slotSpec.from, timeZone);
    if (from.problem) return from;
    const until = parseBounds(id, 'until', slotSpec.until, timeZone);
    if (until.problem) return until;
    if (!from.bounds.some((bound) => bound instanceof Temporal.Instant)) {
        return {
            problem: problem(
                'missing-start',
                `from: needs a fixed start in ${id}`,
                [id],
            ),
        };
    }
    return {
        slot: {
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

    let slotSpecs;
    if (spec.planned !== undefined) {
        if (SLOT_KEYS.some((key) => spec[key] !== undefined)) {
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
        slotSpecs = spec.planned;
    } else {
        slotSpecs = [spec];
    }

    const planned = [];
    for (const [index, slotSpec] of slotSpecs.entries()) {
        const parsed = parseSlot(id, index, slotSpec ?? {}, timeZone);
        if (parsed.problem) return parsed;
        planned.push(parsed.slot);
    }
    return {
        entry: {
            id,
            name: spec.name ?? id,
            kind,
            planned,
            scheduled: [],
            progress,
            display: { ...display },
        },
    };
}

function formatSlot(slot, timeZone) {
    const spec = { effort: formatEffort(slot.effort) };
    if (slot.from.length > 0) {
        spec.from = unwrapSingle(
            slot.from.map((bound) => formatBound(bound, timeZone)),
        );
    }
    if (slot.until.length > 0) {
        spec.until = unwrapSingle(
            slot.until.map((bound) => formatBound(bound, timeZone)),
        );
    }
    return spec;
}

export function formatEntry(entry, timeZone) {
    const spec = { id: entry.id };
    if (entry.name !== entry.id) spec.name = entry.name;
    if (entry.kind !== 'task') spec.kind = entry.kind;
    const slots = entry.planned.map((slot) => formatSlot(slot, timeZone));
    if (slots.length === 1) Object.assign(spec, slots[0]);
    else spec.planned = slots;
    if (entry.progress !== 0) spec.progress = entry.progress;
    if (Object.keys(entry.display).length > 0)
        spec.display = { ...entry.display };
    return spec;
}
