import { describe, expect, test } from 'vitest';
import {
    Temporal,
    addDuration,
    durationBetween,
    exactDuration,
    floor,
    formatDuration,
    formatEffort,
    formatTime,
    isExactDuration,
    isValidTimeZone,
    parseDuration,
    parseInstant,
    toInstant,
    toPlainDateTime,
    tryParseDuration,
} from '../../src/time/temporal_utils.js';

describe('parseDuration', () => {
    test.each([
        ['3h', 'PT3H'],
        ['2w', 'P2W'],
        ['30min', 'PT30M'],
        ['1m', 'P1M'],
        ['PT3H', 'PT3H'],
        ['P1DT2H', 'P1DT2H'],
        ['1d 2h', 'P1DT2H'],
    ])('%s', (input, expected) => {
        expect(parseDuration(input).toString()).toBe(expected);
    });
});

describe('parseInstant', () => {
    test.each([
        ['date', '2026-03-02', '2026-03-02T00:00:00Z'],
        ['plain', '2026-03-02 10:00', '2026-03-02T10:00:00Z'],
        ['dotted time', '2026-03-02 10.30.15', '2026-03-02T10:30:15Z'],
        ['UTC', '2026-03-02T10:00:00Z', '2026-03-02T10:00:00Z'],
        ['offset', '2026-03-02T10:00:00+09:00', '2026-03-02T01:00:00Z'],
        ['compact offset', '2026-03-02T10:00+0900', '2026-03-02T01:00:00Z'],
        ['zone', '2026-03-02T10:00:00[Asia/Tokyo]', '2026-03-02T01:00:00Z'],
        [
            'offset and zone',
            '2026-03-02T10:00:00+09:00[Asia/Tokyo]',
            '2026-03-02T01:00:00Z',
        ],
    ])('%s', (_, input, expected) => {
        expect(parseInstant(input, 'UTC').toString()).toBe(expected);
    });
});

const berlin = 'Europe/Berlin';

describe('time zones', () => {
    test('addDuration: 1d across the spring DST change is 23h', () => {
        const start = Temporal.Instant.from('2026-03-28T23:00:00Z'); // 03-29 00:00 Berlin
        const end = addDuration(
            start,
            Temporal.Duration.from({ days: 1 }),
            berlin,
        );
        expect(end.toString()).toBe('2026-03-29T22:00:00Z'); // 03-30 00:00 Berlin
    });

    test('toPlainDateTime reads the wall clock in the zone', () => {
        const instant = Temporal.Instant.from('2026-03-04T23:30:00Z');
        expect(toPlainDateTime(instant, berlin).day).toBe(5);
    });

    test('floor to day lands on the zone midnight', () => {
        const instant = Temporal.Instant.from('2026-03-04T23:30:00Z');
        expect(floor(instant, 'day', berlin).toString()).toBe(
            '2026-03-04T23:00:00Z',
        );
    });

    test('durationBetween round-trips with addDuration', () => {
        const start = Temporal.Instant.from('2026-03-28T23:00:00Z');
        const end = Temporal.Instant.from('2026-03-31T08:00:00Z');
        const d = durationBetween(start, end, berlin);
        expect(addDuration(start, d, berlin).equals(end)).toBe(true);
    });
});

describe('tryParseDuration', () => {
    test.each(['3h', '1d 2h', 'PT3H'])('accepts %s', (s) =>
        expect(tryParseDuration(s)).not.toBeNull(),
    );
    test.each(['', '3x', 'soon'])('rejects %j', (s) =>
        expect(tryParseDuration(s)).toBeNull(),
    );
    test.each([2, undefined, null, {}])('rejects non-string %j', (v) =>
        expect(tryParseDuration(v)).toBeNull(),
    );
});

describe('isValidTimeZone', () => {
    test('accepts zone ids and rejects others', () => {
        expect(isValidTimeZone('UTC')).toBe(true);
        expect(isValidTimeZone('Europe/Berlin')).toBe(true);
        expect(isValidTimeZone('Mars/Base')).toBe(false);
        expect(isValidTimeZone(null)).toBe(false);
    });
});

describe('formatDuration', () => {
    test('keeps days as the largest unit, independent of today', () => {
        expect(formatDuration(Temporal.Duration.from({ days: 35 }))).toBe(
            '35 days',
        );
        expect(
            formatDuration(Temporal.Duration.from({ days: 1, hours: 26 }), {
                showMilliseconds: false,
            }),
        ).toBe('2 days, 2 hours');
    });

    test('keeps calendar fields as given', () => {
        expect(
            formatDuration(Temporal.Duration.from({ months: 1, days: 5 })),
        ).toBe('1 month, 5 days');
    });
});

describe('exactDuration', () => {
    test('weeks and days become hours', () =>
        expect(exactDuration(Temporal.Duration.from('P1W1D')).toString()).toBe(
            'PT192H',
        ));
    test('isExactDuration', () => {
        expect(isExactDuration(Temporal.Duration.from('P1W2DT3H'))).toBe(true);
        expect(isExactDuration(Temporal.Duration.from('P1M'))).toBe(false);
        expect(isExactDuration(Temporal.Duration.from('P1Y'))).toBe(false);
    });
    test('throws RangeError on years or months', () => {
        expect(() => exactDuration(Temporal.Duration.from('P1Y'))).toThrow(
            RangeError,
        );
        expect(() => exactDuration(Temporal.Duration.from('P1M'))).toThrow(
            RangeError,
        );
    });
});

describe('formatEffort', () => {
    test('writes each field unbalanced', () => {
        expect(formatEffort(Temporal.Duration.from('P1DT2H'))).toBe('1d 2h');
        expect(formatEffort(Temporal.Duration.from('P1Y2M3W'))).toBe(
            '1y 2mo 3w',
        );
        expect(formatEffort(Temporal.Duration.from('PT90M'))).toBe('90min');
    });
});

describe('formatTime', () => {
    const tz = 'Europe/Berlin';
    const at = (iso) => toInstant(Temporal.PlainDateTime.from(iso), tz);

    test('writes a date alone at midnight, else minutes or seconds', () => {
        expect(formatTime(at('2026-03-05T10:30'), tz)).toBe('2026-03-05T10:30');
        expect(formatTime(at('2026-03-05'), tz)).toBe('2026-03-05');
        expect(formatTime(at('2026-03-05T10:30:15'), tz)).toBe(
            '2026-03-05T10:30:15',
        );
    });
});
