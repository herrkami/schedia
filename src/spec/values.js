import {
    Temporal,
    toInstant,
    toPlainDateTime,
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

/** @returns {Temporal.Instant|{ref: string, at: 'start'|'end'}|null} */
export function parseBound(value, timeZone) {
    const time = parseTime(value, timeZone);
    if (time) return time;
    if (typeof value !== 'string' || value === '') return null;
    const dot = value.lastIndexOf('.');
    const suffix = value.slice(dot + 1);
    if (dot > 0 && (suffix === 'start' || suffix === 'end')) {
        return { ref: value.slice(0, dot), at: suffix };
    }
    return { ref: value, at: 'end' };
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
    return `${bound.ref}.${bound.at}`;
}

/** Unbalanced, e.g. P1DT2H gives '1d 2h'. */
export function formatEffort(duration) {
    return EFFORT_FIELDS.filter(([field]) => duration[field] !== 0)
        .map(([field, short]) => `${duration[field]}${short}`)
        .join(' ');
}
