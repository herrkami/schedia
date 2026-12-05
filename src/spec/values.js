import {
    Temporal,
    isExactDuration,
    toInstant,
    toPlainDateTime,
    tryParseDuration,
} from '../time/temporal_utils.js';

const STRING_PARSERS = [
    (str) => Temporal.Instant.from(str),
    (str) => Temporal.ZonedDateTime.from(str).toInstant(),
    (str, timeZone) => toInstant(Temporal.PlainDateTime.from(str), timeZone),
];

const EFFORT_FIELDS = [
    ['years', 'y'],
    ['months', 'mo'],
    ['weeks', 'w'],
    ['days', 'd'],
    ['hours', 'h'],
    ['minutes', 'min'],
    ['seconds', 's'],
    ['milliseconds', 'ms'],
];

const isMidnight = (pdt) => pdt.toPlainTime().equals(new Temporal.PlainTime());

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

const OFFSET_FORM = /^(\S+)\s+([+-])\s+(\S.*)$/;

function parseReference(text) {
    const dot = text.lastIndexOf('.');
    const suffix = text.slice(dot + 1);
    if (dot > 0 && (suffix === 'start' || suffix === 'end')) {
        return { ref: text.slice(0, dot), at: suffix };
    }
    return { ref: text, at: 'end' };
}

/** @returns {Temporal.Instant|{ref: string, at: 'start'|'end', offset?: Temporal.Duration}|null} */
export function parseBound(value, timeZone) {
    const time = parseTime(value, timeZone);
    if (time) return time;
    if (typeof value !== 'string' || value === '') return null;
    const match = OFFSET_FORM.exec(value);
    if (!match) return parseReference(value);
    const offset = tryParseDuration(match[3]);
    if (!offset || !isExactDuration(offset)) return null;
    return {
        ...parseReference(match[1]),
        offset: match[2] === '-' ? offset.negated() : offset,
    };
}

export function formatTime(instant, timeZone) {
    const local = toPlainDateTime(instant, timeZone);
    if (isMidnight(local)) return local.toPlainDate().toString();
    const wholeMinutes =
        local.second === 0 &&
        local.millisecond === 0 &&
        local.microsecond === 0 &&
        local.nanosecond === 0;
    return local.toString(wholeMinutes ? { smallestUnit: 'minute' } : {});
}

export function formatBound(bound, timeZone) {
    if (bound instanceof Temporal.Instant) return formatTime(bound, timeZone);
    const text = `${bound.ref}.${bound.at}`;
    if (!bound.offset || bound.offset.sign === 0) return text;
    const sign = bound.offset.sign < 0 ? '-' : '+';
    return `${text} ${sign} ${formatEffort(bound.offset.abs())}`;
}

/** Unbalanced, e.g. P1DT2H gives '1d 2h'. */
export function formatEffort(duration) {
    return EFFORT_FIELDS.filter(([field]) => duration[field] !== 0)
        .map(([field, short]) => `${duration[field]}${short}`)
        .join(' ');
}
