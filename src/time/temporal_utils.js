// Always use polyfill for consistent behavior across browsers
// Native Temporal support is still experimental in some browsers
import { Temporal } from 'temporal-polyfill';

// Unit short forms for duration formatting
const UNIT_SHORT_FORMS = {
    year: 'y',
    month: 'mo',
    week: 'w',
    day: 'd',
    hour: 'h',
    minute: 'min',
    second: 's',
    millisecond: 'ms',
};

/**
 * Ensure input is a Temporal.Instant
 * @param {Temporal.Instant|Date|string|number} input
 * @param {string} timeZone - reads zone-less input (PlainDateTime, string)
 * @returns {Temporal.Instant}
 */
export function ensureInstant(input, timeZone) {
    if (input instanceof Temporal.Instant) {
        return input;
    }
    if (input instanceof Temporal.ZonedDateTime) {
        return input.toInstant();
    }
    if (input instanceof Temporal.PlainDateTime) {
        return input.toZonedDateTime(timeZone).toInstant();
    }
    if (input instanceof Date) {
        return Temporal.Instant.fromEpochMilliseconds(input.getTime());
    }
    if (typeof input === 'number') {
        return Temporal.Instant.fromEpochMilliseconds(input);
    }
    if (typeof input === 'string') {
        return parseInstant(input, timeZone);
    }
    throw new Error(`Cannot convert ${typeof input} to Temporal.Instant`);
}

/**
 * Convert Instant to the wall-clock PlainDateTime in a time zone
 * @param {Temporal.Instant} instant
 * @param {string} timeZone
 * @returns {Temporal.PlainDateTime}
 */
export function toPlainDateTime(instant, timeZone) {
    return instant.toZonedDateTimeISO(timeZone).toPlainDateTime();
}

/**
 * Convert a wall-clock PlainDateTime in a time zone back to an Instant
 * @param {Temporal.PlainDateTime} pdt
 * @param {string} timeZone
 * @returns {Temporal.Instant}
 */
export function toInstant(pdt, timeZone) {
    return pdt.toZonedDateTime(timeZone).toInstant();
}

export function localDate(instant, timeZone) {
    return instant.toZonedDateTimeISO(timeZone).toPlainDate();
}

/**
 * Instant of a wall-clock time on a date; '24:00' is the next date's midnight.
 * A time skipped by a DST change shifts forward; a repeated time takes
 * its earlier occurrence ('compatible').
 * @param {Temporal.PlainDate} date
 * @param {string} hhmm 'HH:MM'
 * @param {string} timeZone
 * @returns {Temporal.Instant}
 */
export function wallClockInstant(date, hhmm, timeZone) {
    const [hour, minute] = hhmm.split(':').map(Number);
    const day = hour === 24 ? date.add({ days: 1 }) : date;
    return day
        .toPlainDateTime({ hour: hour % 24, minute })
        .toZonedDateTime(timeZone, { disambiguation: 'compatible' })
        .toInstant();
}

/** @returns {boolean} whether timeZone is a time zone id Temporal accepts */
export function isValidTimeZone(timeZone) {
    if (typeof timeZone !== 'string') return false;
    try {
        Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(timeZone);
        return true;
    } catch {
        return false;
    }
}

const SHORT_DURATION_UNITS = {
    y: 'year',
    mo: 'month',
    m: 'month',
    w: 'week',
    d: 'day',
    h: 'hour',
    min: 'minute',
    s: 'second',
    ms: 'millisecond',
};
const SHORT_DURATION_PART = /^(\d+)(y|mo|m|w|d|h|min|s|ms)$/;
const DEFAULT_DURATION = { value: 1, unit: 'day' };

/**
 * Parse a duration: ISO 8601 ("PT3H", "P1DT2H") or short format, optionally
 * compound ("3h", "1d 2h").
 * @param {string} durationStr
 * @returns {Temporal.Duration|null} null if invalid or not a string
 */
export function tryParseDuration(durationStr) {
    if (typeof durationStr !== 'string') return null;
    const str = durationStr.trim();
    try {
        if (/^[+-]?P/i.test(str)) return Temporal.Duration.from(str);

        const fields = {};
        for (const part of str.split(/\s+/)) {
            const matches = part.match(SHORT_DURATION_PART);
            if (!matches) throw new RangeError(part);
            const field = SHORT_DURATION_UNITS[matches[2]] + 's';
            fields[field] = (fields[field] ?? 0) + parseInt(matches[1], 10);
        }
        return Temporal.Duration.from(fields);
    } catch {
        return null;
    }
}

/**
 * Like tryParseDuration, but invalid input warns and yields one day.
 * @param {string} durationStr
 * @returns {Temporal.Duration}
 */
export function parseDuration(durationStr) {
    const duration = tryParseDuration(durationStr);
    if (duration) return duration;
    console.warn(`Invalid duration "${durationStr}", defaulting to 1 day`);
    return Temporal.Duration.from({ days: 1 });
}

/**
 * Parse a single-unit short duration ("1d", "2h", "30min") into value and unit name
 * @param {string} durationStr
 * @returns {{value: number, unit: string}}
 */
export function parseDurationString(durationStr) {
    const matches = durationStr.trim().match(SHORT_DURATION_PART);
    if (!matches) {
        console.warn(`Invalid duration "${durationStr}", defaulting to 1 day`);
        return DEFAULT_DURATION;
    }
    return {
        value: parseInt(matches[1], 10),
        unit: SHORT_DURATION_UNITS[matches[2]],
    };
}

/** @returns {boolean} whether duration has no years or months, so it has a fixed length */
export function isExactDuration(duration) {
    return duration.years === 0 && duration.months === 0;
}

/**
 * Exact time: a week is 7 days and a day is 24 hours.
 * @param {Temporal.Duration} duration
 * @returns {Temporal.Duration} balanced to hours
 * @throws {RangeError} if duration has years or months
 */
export function exactDuration(duration) {
    if (!isExactDuration(duration)) {
        throw new RangeError(
            `Duration ${duration} has years or months, which have no fixed length`,
        );
    }
    const { weeks, days } = duration;
    return duration
        .with({ weeks: 0, days: 0 })
        .add({ hours: (weeks * 7 + days) * 24 })
        .round({ largestUnit: 'hour' });
}

const NS_PER_MICROSECOND = 1_000n;
const NS_PER_MILLISECOND = 1_000n * NS_PER_MICROSECOND;
const NS_PER_SECOND = 1_000n * NS_PER_MILLISECOND;
const NS_PER_MINUTE = 60n * NS_PER_SECOND;
const NS_PER_HOUR = 60n * NS_PER_MINUTE;

/**
 * BigInt, because Number is exact only up to about 104 days of nanoseconds.
 * @param {Temporal.Duration} duration exact: no years, months, weeks or days
 * @returns {bigint}
 */
export function durationNanoseconds(duration) {
    return (
        BigInt(duration.hours) * NS_PER_HOUR +
        BigInt(duration.minutes) * NS_PER_MINUTE +
        BigInt(duration.seconds) * NS_PER_SECOND +
        BigInt(duration.milliseconds) * NS_PER_MILLISECOND +
        BigInt(duration.microseconds) * NS_PER_MICROSECOND +
        BigInt(duration.nanoseconds)
    );
}

/** @returns {Temporal.Duration} exact time balanced to days of 24 h */
export function nanosecondsToDuration(nanoseconds) {
    return Temporal.Duration.from({
        hours: Number(nanoseconds / NS_PER_HOUR),
        nanoseconds: Number(nanoseconds % NS_PER_HOUR),
    }).round({ largestUnit: 'day' });
}

/** @returns {bigint} nanoseconds from start to end */
export function nanosecondsBetween(start, end) {
    return end.epochNanoseconds - start.epochNanoseconds;
}

/** @param {bigint} nanoseconds */
export function addNanoseconds(instant, nanoseconds) {
    return Temporal.Instant.fromEpochNanoseconds(
        instant.epochNanoseconds + nanoseconds,
    );
}

/**
 * Parse input into Temporal.Instant
 * Handles: Instant, Date, string ("YYYY-MM-DD" or "YYYY-MM-DD HH:mm:ss.SSS")
 * @param {Temporal.Instant|Date|string} input
 * @param {string} timeZone - reads zone-less input
 * @param {string} dateSeparator
 * @param {RegExp} timeSeparator
 * @returns {Temporal.Instant}
 */
export function parseInstant(
    input,
    timeZone,
    dateSeparator = '-',
    timeSeparator = /[.:]/,
) {
    if (input instanceof Temporal.Instant) {
        return input;
    }
    if (input instanceof Temporal.ZonedDateTime) {
        return input.toInstant();
    }
    if (input instanceof Temporal.PlainDateTime) {
        return input.toZonedDateTime(timeZone).toInstant();
    }
    if (input instanceof Date) {
        return Temporal.Instant.fromEpochMilliseconds(input.getTime());
    }

    if (typeof input === 'string') {
        // Try ISO format first
        const normalized = input.trim().replace(' ', 'T');
        if (normalized.includes('T') || normalized.includes('Z')) {
            const iso = parseIsoInstant(normalized, timeZone);
            if (iso) return iso;
        }

        // Manual parsing for custom formats
        const parts = input.trim().split(' ');
        const dateParts = parts[0].split(dateSeparator).map(Number);
        const timeParts =
            parts[1] && parts[1].trim()
                ? parts[1].split(timeSeparator).map(Number)
                : [];

        const year = dateParts[0];
        const month = dateParts[1] || 1;
        const day = dateParts[2] || 1;
        const hour = timeParts[0] || 0;
        const minute = timeParts[1] || 0;
        const second = timeParts[2] || 0;
        const millisecond = timeParts[3] || 0;

        const pdt = Temporal.PlainDateTime.from({
            year,
            month,
            day,
            hour,
            minute,
            second,
            millisecond,
        });
        return pdt.toZonedDateTime(timeZone).toInstant();
    }

    throw new Error(`Cannot parse instant from ${typeof input}`);
}

/**
 * Parse an ISO 8601 string with offset ("…Z", "…+09:00"), time zone
 * ("…[Asia/Tokyo]"), or neither (read in timeZone).
 * @param {string} str
 * @param {string} timeZone
 * @returns {Temporal.Instant|null} null if not valid ISO 8601
 */
function parseIsoInstant(str, timeZone) {
    // Most specific first: PlainDateTime.from silently drops offsets and zones.
    const parsers = [
        (s) => Temporal.Instant.from(s),
        (s) => Temporal.ZonedDateTime.from(s).toInstant(),
        (s) => toInstant(Temporal.PlainDateTime.from(s), timeZone),
    ];
    for (const parse of parsers) {
        try {
            return parse(str);
        } catch {
            // try the next, less specific form
        }
    }
    return null;
}

/**
 * Add duration to an instant
 * @param {Temporal.Instant|Date|string} instant
 * @param {number} qty
 * @param {string} scale
 * @param {string} timeZone
 * @returns {Temporal.Instant}
 */
export function add(instant, qty, scale, timeZone) {
    const pluralScale = scale.endsWith('s') ? scale : scale + 's';
    return addDuration(
        instant,
        Temporal.Duration.from({ [pluralScale]: parseInt(qty, 10) }),
        timeZone,
    );
}

/**
 * Add a Temporal.Duration to an instant, calendar-aware in a time zone
 * @param {Temporal.Instant|Date|string} instant
 * @param {Temporal.Duration} duration
 * @param {string} timeZone
 * @returns {Temporal.Instant}
 */
export function addDuration(instant, duration, timeZone) {
    return ensureInstant(instant, timeZone)
        .toZonedDateTimeISO(timeZone)
        .add(duration)
        .toInstant();
}

/**
 * Duration from start to end in days and smaller units, so that
 * addDuration(start, durationBetween(start, end, tz), tz) equals end.
 * @param {Temporal.Instant} start
 * @param {Temporal.Instant} end
 * @param {string} timeZone
 * @returns {Temporal.Duration}
 */
export function durationBetween(start, end, timeZone) {
    // until() counts days forward from start, as addDuration does; since()
    // counts back from end and differs by an hour across a DST change.
    return start
        .toZonedDateTimeISO(timeZone)
        .until(end.toZonedDateTimeISO(timeZone), { largestUnit: 'day' });
}

/**
 * Get the start of a time unit
 * @param {Temporal.Instant|Date|string} instant
 * @param {string} scale
 * @param {string} timeZone
 * @returns {Temporal.Instant}
 */
export function floor(instant, scale, timeZone) {
    const pdt = toPlainDateTime(ensureInstant(instant, timeZone), timeZone);

    let truncated;
    switch (scale) {
        case 'year':
            truncated = pdt.with({
                month: 1,
                day: 1,
                hour: 0,
                minute: 0,
                second: 0,
                millisecond: 0,
            });
            break;
        case 'month':
            truncated = pdt.with({
                day: 1,
                hour: 0,
                minute: 0,
                second: 0,
                millisecond: 0,
            });
            break;
        case 'week': {
            // Get to start of week (assuming Monday is first day)
            const dayOfWeek = pdt.dayOfWeek; // 1 = Monday, 7 = Sunday
            const daysToSubtract = dayOfWeek - 1;
            truncated = pdt
                .subtract({ days: daysToSubtract })
                .with({ hour: 0, minute: 0, second: 0, millisecond: 0 });
            break;
        }
        case 'day':
            truncated = pdt.with({
                hour: 0,
                minute: 0,
                second: 0,
                millisecond: 0,
            });
            break;
        case 'hour':
            truncated = pdt.with({ minute: 0, second: 0, millisecond: 0 });
            break;
        case 'minute':
            truncated = pdt.with({ second: 0, millisecond: 0 });
            break;
        case 'second':
            truncated = pdt.with({ millisecond: 0 });
            break;
        default:
            truncated = pdt;
    }

    return toInstant(truncated, timeZone);
}

/**
 * Format an instant using a format string
 * @param {Temporal.Instant|Date|string} instant
 * @param {string} formatStr - Format string like 'YYYY-MM-DD HH:mm:ss.SSS'
 * @param {string} lang - Language code for month names
 * @param {string} timeZone
 * @returns {string}
 */
export function format(instant, formatStr, lang, timeZone) {
    const inst = ensureInstant(instant, timeZone);
    const pdt = toPlainDateTime(inst, timeZone);

    // Get localized month names directly from PlainDateTime
    const monthName = pdt.toLocaleString(lang, { month: 'long' });
    const monthNameCapitalized =
        monthName.charAt(0).toUpperCase() + monthName.slice(1);

    const formatMap = {
        YYYY: String(pdt.year),
        MM: String(pdt.month).padStart(2, '0'),
        DD: String(pdt.day).padStart(2, '0'),
        D: String(pdt.day),
        HH: String(pdt.hour).padStart(2, '0'),
        mm: String(pdt.minute).padStart(2, '0'),
        ss: String(pdt.second).padStart(2, '0'),
        SSS: String(pdt.millisecond).padStart(3, '0'),
        MMMM: monthNameCapitalized,
        MMM: pdt.toLocaleString(lang, { month: 'short' }),
    };

    let result = formatStr;
    const formattedValues = [];

    // Replace longer tokens first to avoid partial matches
    Object.keys(formatMap)
        .sort((a, b) => b.length - a.length)
        .forEach((key) => {
            if (result.includes(key)) {
                result = result.replaceAll(key, `$${formattedValues.length}`);
                formattedValues.push(formatMap[key]);
            }
        });

    formattedValues.forEach((value, i) => {
        result = result.replaceAll(`$${i}`, value);
    });

    return result;
}

/**
 * Format a Temporal.Duration into a human-readable string
 * @param {Temporal.Duration} duration - Duration to format
 * @param {object} options - Formatting options
 * @returns {string}
 */
export function formatDuration(duration, options = {}) {
    const {
        showMilliseconds = true,
        maxUnits = null,
        shortForm = false,
    } = options;

    // Handle zero duration
    const { sign } = duration;
    if (sign === 0) return shortForm ? '0ms' : '0 milliseconds';
    if (sign < 0) return '-' + formatDuration(duration.negated(), options);

    // Days are the largest unit balanced: months and years have no fixed
    // length, so any the duration already has are kept as given.
    const balanced = duration.with({ years: 0, months: 0, weeks: 0 }).round({
        largestUnit: 'day',
        smallestUnit: showMilliseconds ? 'millisecond' : 'second',
    });
    const calendarFields = {
        years: duration.years,
        months: duration.months,
        weeks: duration.weeks,
    };

    const parts = [];
    const unitOrder = [
        'years',
        'months',
        'weeks',
        'days',
        'hours',
        'minutes',
        'seconds',
    ];
    if (showMilliseconds) unitOrder.push('milliseconds');

    for (const unit of unitOrder) {
        const value = calendarFields[unit] ?? balanced[unit];
        if (value > 0) {
            const singular = unit.slice(0, -1);
            const label = shortForm
                ? UNIT_SHORT_FORMS[singular]
                : value === 1
                  ? singular
                  : unit;
            const separator = shortForm ? '' : ' ';
            parts.push(`${value}${separator}${label}`);
        }

        if (maxUnits && parts.length >= maxUnits) break;
    }

    if (parts.length === 0 && !showMilliseconds) {
        return shortForm ? '<1s' : 'less than 1 second';
    }

    return parts.join(shortForm ? ' ' : ', ');
}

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

/** Unbalanced, e.g. P1DT2H gives '1d 2h'; the form specs write efforts and offsets in. */
export function formatEffort(duration) {
    return EFFORT_FIELDS.filter(([field]) => duration[field] !== 0)
        .map(([field, short]) => `${duration[field]}${short}`)
        .join(' ');
}

const isMidnight = (pdt) => pdt.toPlainTime().equals(new Temporal.PlainTime());

/** Local wall-clock time as specs write it: a date alone at midnight. */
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

/**
 * Format an instant, showing only non-zero time units
 * @param {Temporal.Instant|Date|string} instant
 * @param {object} options - `timeZone` is required
 * @returns {string}
 */
export function formatDatetime(instant, options) {
    const {
        timeZone,
        lang = 'en',
        showMilliseconds = true,
        showSeconds = true,
        showDate = true,
        maxTimeUnits = null,
    } = options;

    const pdt = toPlainDateTime(ensureInstant(instant, timeZone), timeZone);
    const dateStr = format(instant, 'MMM D, YYYY', lang, timeZone);

    const hours = pdt.hour;
    const minutes = pdt.minute;
    const seconds = pdt.second;
    const milliseconds = pdt.millisecond;

    const timeParts = [];

    if (hours > 0) {
        timeParts.push(`${hours} ${hours === 1 ? 'hour' : 'hours'}`);
    }

    if (minutes > 0) {
        timeParts.push(`${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`);
    }

    if (showSeconds && seconds > 0) {
        timeParts.push(`${seconds} ${seconds === 1 ? 'second' : 'seconds'}`);
    }

    if (showMilliseconds && milliseconds > 0) {
        timeParts.push(
            `${milliseconds} ${milliseconds === 1 ? 'millisecond' : 'milliseconds'}`,
        );
    }

    if (maxTimeUnits && timeParts.length > maxTimeUnits) {
        timeParts.splice(maxTimeUnits);
    }

    // Handle special cases - when all time components are zero
    if (timeParts.length === 0) {
        if (
            hours === 0 &&
            minutes === 0 &&
            seconds === 0 &&
            milliseconds === 0
        ) {
            timeParts.push('midnight');
        } else if (showMilliseconds) {
            timeParts.push('0 milliseconds');
        } else if (showSeconds) {
            timeParts.push('0 seconds');
        } else {
            timeParts.push('0 minutes');
        }
    }

    const timeStr = timeParts.join(', ');

    if (showDate) {
        return `${dateStr} at ${timeStr}`;
    } else {
        return timeStr;
    }
}

/**
 * Check if a string represents a relative time offset (starts with '+' or '-')
 * @param {string} str - Time string like '-2d', '+5d', or '2024-01-01'
 * @returns {boolean}
 */
export function isRelativeOffset(str) {
    if (typeof str !== 'string') return false;
    return str.startsWith('+') || str.startsWith('-');
}

/**
 * Apply a relative offset to a reference instant, or parse as absolute
 * @param {string} offsetOrAbsolute - Relative offset like '-2d', '+5d', or absolute date '2024-01-01'
 * @param {Temporal.Instant} reference - Reference instant (used only if offsetOrAbsolute is relative)
 * @param {string} timeZone
 * @returns {Temporal.Instant}
 */
export function applyRelativeOffset(offsetOrAbsolute, reference, timeZone) {
    if (!isRelativeOffset(offsetOrAbsolute)) {
        return ensureInstant(offsetOrAbsolute, timeZone);
    }

    const sign = offsetOrAbsolute.startsWith('-') ? -1 : 1;
    const durationStr = offsetOrAbsolute.slice(1); // Remove leading +/-
    const { value, unit } = parseDurationString(durationStr);

    return add(reference, sign * value, unit, timeZone);
}

// Export Temporal for direct access if needed
export { Temporal };
