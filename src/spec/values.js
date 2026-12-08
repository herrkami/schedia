import {
    Temporal,
    formatEffort,
    formatTime,
    isExactDuration,
    toInstant,
    tryParseDuration,
} from '../time/temporal_utils.js';

const STRING_PARSERS = [
    (str) => Temporal.Instant.from(str),
    (str) => Temporal.ZonedDateTime.from(str).toInstant(),
    (str, timeZone) => toInstant(Temporal.PlainDateTime.from(str), timeZone),
];

/** @returns {Temporal.Instant|null} */
export function parseTime(value, timeZone) {
    if (value instanceof Temporal.Instant) return value;
    if (value instanceof Temporal.ZonedDateTime) return value.toInstant();
    if (value instanceof Temporal.PlainDateTime) {
        return toInstant(value, timeZone);
    }
    if (value instanceof Temporal.PlainDate) {
        return toInstant(value.toPlainDateTime(), timeZone);
    }
    if (typeof value !== 'string') return null;
    for (const parse of STRING_PARSERS) {
        try {
            return parse(value, timeZone);
        } catch {
            // try the next format
        }
    }
    return null;
}

const DEPENDENCY_FORM = /^(\S.*?)\s+(after|before)\s+(\S+)$/;

/** `<id>.start|end`; a bare id is `.end` after `after`, `.start` after `before`. */
function parseAnchorEdge(text, side) {
    const dot = text.lastIndexOf('.');
    const suffix = text.slice(dot + 1);
    if (dot > 0 && (suffix === 'start' || suffix === 'end')) {
        return { ref: text.slice(0, dot), edge: suffix };
    }
    return { ref: text, edge: side === 'after' ? 'end' : 'start' };
}

/** @returns {Temporal.Duration|null} null unless non-negative and exact */
function parseOffset(value) {
    const offset =
        value instanceof Temporal.Duration ? value : tryParseDuration(value);
    if (!offset || offset.sign < 0 || !isExactDuration(offset)) return null;
    return offset;
}

const DEPENDENCY_KEYS = ['after', 'before', 'offset'];
const OFFSET_KEYS = ['duration', 'in'];
const hasOnlyKeys = (object, keys) =>
    Object.keys(object).every((key) => keys.includes(key));

/** Null for a time instead of an entry edge, such as `2026-12-08.end`. */
function dependency(edgeText, side, offset, offsetIn, timeZone) {
    if (typeof edgeText !== 'string' || edgeText === '' || !offset) return null;
    const edge = parseAnchorEdge(edgeText, side);
    if (parseTime(edgeText, timeZone) || parseTime(edge.ref, timeZone)) {
        return null;
    }
    return { ...edge, side, offset, offsetIn };
}

function parseDependencyString(text, timeZone) {
    const match = DEPENDENCY_FORM.exec(text);
    if (!match) {
        return dependency(
            text,
            'after',
            new Temporal.Duration(),
            null,
            timeZone,
        );
    }
    const [, offset, side, edgeText] = match;
    return dependency(edgeText, side, parseOffset(offset), null, timeZone);
}

function parseDependencyObject(value, timeZone) {
    if (!hasOnlyKeys(value, DEPENDENCY_KEYS)) return null;
    if ('after' in value === 'before' in value) return null;
    const side = 'after' in value ? 'after' : 'before';
    const { offset = new Temporal.Duration() } = value;
    if (typeof offset === 'string' || offset instanceof Temporal.Duration) {
        return dependency(
            value[side],
            side,
            parseOffset(offset),
            null,
            timeZone,
        );
    }
    if (offset === null || typeof offset !== 'object') return null;
    if (!hasOnlyKeys(offset, OFFSET_KEYS)) return null;
    if (typeof offset.in !== 'string' || offset.in === '') return null;
    return dependency(
        value[side],
        side,
        parseOffset(offset.duration),
        offset.in,
        timeZone,
    );
}

/**
 * A time, or a dependency in string (`1d after design.end`) or object form
 * (`{ after: 'design.end', offset: '1d' }`).
 * @returns {Temporal.Instant|{ref: string, edge: 'start'|'end', side: 'after'|'before', offset: Temporal.Duration, offsetIn: string|null}|null}
 */
export function parseLimit(value, timeZone) {
    const time = parseTime(value, timeZone);
    if (time) return time;
    if (typeof value === 'string')
        return parseDependencyString(value, timeZone);
    if (value !== null && typeof value === 'object') {
        return parseDependencyObject(value, timeZone);
    }
    return null;
}

/** The string form where it keeps the limit, else the object form. */
export function formatLimit(limit, timeZone) {
    if (limit instanceof Temporal.Instant) return formatTime(limit, timeZone);
    const edge = `${limit.ref}.${limit.edge}`;
    if (limit.offsetIn) {
        const duration = formatEffort(limit.offset) || '0h';
        const offset = { duration, in: limit.offsetIn };
        return { [limit.side]: edge, offset };
    }
    if (limit.offset.sign !== 0) {
        return `${formatEffort(limit.offset)} ${limit.side} ${edge}`;
    }
    return limit.side === 'after' ? edge : { before: edge };
}
