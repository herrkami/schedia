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

const ANCHOR_FORM = /^(\S.*?)\s+(after|before)\s+(\S+)$/;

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
function parseGap(value) {
    const gap =
        value instanceof Temporal.Duration ? value : tryParseDuration(value);
    if (!gap || gap.sign < 0 || !isExactDuration(gap)) return null;
    return gap;
}

const ANCHOR_KEYS = ['after', 'before', 'gap'];
const GAP_KEYS = ['duration', 'in'];
const hasOnlyKeys = (object, keys) =>
    Object.keys(object).every((key) => keys.includes(key));

/** Null for a time in place of an entry edge, such as `2026-12-08.end`. */
function anchor(edgeText, side, gap, gapIn, timeZone) {
    if (typeof edgeText !== 'string' || edgeText === '' || !gap) return null;
    const edge = parseAnchorEdge(edgeText, side);
    if (parseTime(edgeText, timeZone) || parseTime(edge.ref, timeZone)) {
        return null;
    }
    return { ...edge, side, gap, gapIn };
}

function parseAnchorString(text, timeZone) {
    const match = ANCHOR_FORM.exec(text);
    if (!match) {
        return anchor(text, 'after', new Temporal.Duration(), null, timeZone);
    }
    const [, gap, side, edgeText] = match;
    return anchor(edgeText, side, parseGap(gap), null, timeZone);
}

function parseAnchorObject(value, timeZone) {
    if (!hasOnlyKeys(value, ANCHOR_KEYS)) return null;
    if ('after' in value === 'before' in value) return null;
    const side = 'after' in value ? 'after' : 'before';
    const { gap = new Temporal.Duration() } = value;
    if (typeof gap === 'string' || gap instanceof Temporal.Duration) {
        return anchor(value[side], side, parseGap(gap), null, timeZone);
    }
    if (gap === null || typeof gap !== 'object') return null;
    if (!hasOnlyKeys(gap, GAP_KEYS)) return null;
    if (typeof gap.in !== 'string' || gap.in === '') return null;
    return anchor(value[side], side, parseGap(gap.duration), gap.in, timeZone);
}

/**
 * A time, or an anchor in string (`1d after design.end`) or object form
 * (`{ after: 'design.end', gap: '1d' }`).
 * @returns {Temporal.Instant|{ref: string, edge: 'start'|'end', side: 'after'|'before', gap: Temporal.Duration, gapIn: string|null}|null}
 */
export function parseLimit(value, timeZone) {
    const time = parseTime(value, timeZone);
    if (time) return time;
    if (typeof value === 'string') return parseAnchorString(value, timeZone);
    if (value !== null && typeof value === 'object') {
        return parseAnchorObject(value, timeZone);
    }
    return null;
}

/** The string form where it keeps the limit, else the object form. */
export function formatLimit(limit, timeZone) {
    if (limit instanceof Temporal.Instant) return formatTime(limit, timeZone);
    const edge = `${limit.ref}.${limit.edge}`;
    if (limit.gapIn) {
        const duration = formatEffort(limit.gap) || '0h';
        const gap = { duration, in: limit.gapIn };
        return { [limit.side]: edge, gap };
    }
    if (limit.gap.sign !== 0) {
        return `${formatEffort(limit.gap)} ${limit.side} ${edge}`;
    }
    return limit.side === 'after' ? edge : { before: edge };
}
