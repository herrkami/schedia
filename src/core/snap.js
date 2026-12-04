const MS = { hour: 3600000, minute: 60000, second: 1000, millisecond: 1 };
const UNITS_PER_NEXT = { hour: 24, minute: 60, second: 60, millisecond: 1000 };

/** Calendar-aligned shape of a duration: months, days and time of day in ms. */
function shapeOf(duration) {
    return {
        months: duration.years * 12 + duration.months,
        days: duration.days + duration.weeks * 7,
        ms:
            duration.hours * MS.hour +
            duration.minutes * MS.minute +
            duration.seconds * MS.second +
            duration.milliseconds,
    };
}

function nearest(zdt, before, after) {
    const toBefore = zdt.epochMilliseconds - before.epochMilliseconds;
    const toAfter = after.epochMilliseconds - zdt.epochMilliseconds;
    return toAfter <= toBefore ? after : before;
}

function roundToCalendar(zdt, startOf, step) {
    const before = startOf(zdt);
    return nearest(zdt, before, startOf(before.add(step)));
}

const startOfYear = (zdt) => zdt.with({ month: 1, day: 1 }).startOfDay();
const startOfMonth = (zdt) => zdt.with({ day: 1 }).startOfDay();
const startOfIsoWeek = (zdt) =>
    zdt.subtract({ days: zdt.dayOfWeek - 1 }).startOfDay();

function roundToTime(unit) {
    return (zdt, duration) => {
        const count = shapeOf(duration).ms / MS[unit];
        const roundingIncrement =
            UNITS_PER_NEXT[unit] % count === 0 ? count : 1;
        return zdt.round({
            smallestUnit: unit,
            roundingIncrement,
            roundingMode: 'halfExpand',
        });
    };
}

const isWhole = (value, size) => value > 0 && value % size === 0;

// Ordered: the first rule that matches decides. Each rule rounds to the
// largest calendar unit that divides the duration.
const RULES = [
    {
        matches: ({ months, days, ms }) =>
            isWhole(months, 12) && days === 0 && ms === 0,
        round: (zdt) => roundToCalendar(zdt, startOfYear, { years: 1 }),
    },
    {
        matches: ({ months, days, ms }) =>
            ms === 0 &&
            ((months > 0 && days === 0) || (months === 0 && isWhole(days, 30))),
        round: (zdt) => roundToCalendar(zdt, startOfMonth, { months: 1 }),
    },
    {
        matches: ({ months, days, ms }) =>
            months === 0 && ms === 0 && isWhole(days, 7),
        round: (zdt) => roundToCalendar(zdt, startOfIsoWeek, { weeks: 1 }),
    },
    {
        matches: ({ days, ms }) => days > 0 && ms === 0,
        round: (zdt) => zdt.round({ smallestUnit: 'day' }),
    },
    ...['hour', 'minute', 'second', 'millisecond'].map((unit) => ({
        matches: ({ ms }) => isWhole(ms, MS[unit]),
        round: roundToTime(unit),
    })),
];

/**
 * Round an instant to the nearest boundary of a duration, aligned to the
 * calendar of a time zone. Ties round up.
 * @param {Temporal.Instant} instant
 * @param {Temporal.Duration} duration
 * @param {string} timeZone
 * @returns {Temporal.Instant}
 */
export function snap(instant, duration, timeZone) {
    const shape = shapeOf(duration);
    const rule = RULES.find(({ matches }) => matches(shape));
    if (!rule) return instant;
    const zdt = instant.toZonedDateTimeISO(timeZone);
    return rule.round(zdt, duration).toInstant();
}
