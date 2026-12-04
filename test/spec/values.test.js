import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import {
    formatBound,
    formatEffort,
    formatTime,
    formatUntil,
    parseBound,
    parseTime,
    parseUntil,
} from '../../src/spec/values.js';

const tz = 'Europe/Berlin';

describe('parseTime', () => {
    test('reads strings in the given time zone', () => {
        expect(parseTime('2026-03-05', 'UTC').toString()).toBe(
            '2026-03-05T00:00:00Z',
        );
        expect(parseTime('2026-03-05', tz).toString()).toBe(
            '2026-03-04T23:00:00Z',
        );
        expect(parseTime('2026-03-05 10:00', 'UTC').toString()).toBe(
            '2026-03-05T10:00:00Z',
        );
        expect(parseTime('2026-03-05T10:00:00+09:00', tz).toString()).toBe(
            '2026-03-05T01:00:00Z',
        );
        expect(parseTime('2026-03-05T10:00[Asia/Tokyo]', tz).toString()).toBe(
            '2026-03-05T01:00:00Z',
        );
    });

    test('accepts Temporal objects', () => {
        const instant = Temporal.Instant.from('2026-03-05T10:00:00Z');
        expect(parseTime(instant, tz)).toBe(instant);
        expect(
            parseTime(Temporal.PlainDate.from('2026-03-05'), tz).toString(),
        ).toBe('2026-03-04T23:00:00Z');
        expect(
            parseTime(
                Temporal.PlainDateTime.from('2026-03-05T10:00'),
                'UTC',
            ).toString(),
        ).toBe('2026-03-05T10:00:00Z');
        expect(
            parseTime(instant.toZonedDateTimeISO(tz), 'UTC').toString(),
        ).toBe('2026-03-05T10:00:00Z');
    });

    test('rejects everything else', () => {
        expect(parseTime(new Date(), 'UTC')).toBeNull();
        expect(parseTime(5, 'UTC')).toBeNull();
        expect(parseTime('nonsense', 'UTC')).toBeNull();
    });
});

describe('parseUntil', () => {
    test('moves local midnight to the end of the day', () => {
        expect(parseUntil('2026-03-06', 'UTC').toString()).toBe(
            '2026-03-07T00:00:00Z',
        );
        expect(parseUntil('2026-03-06 18:00', 'UTC').toString()).toBe(
            '2026-03-06T18:00:00Z',
        );
        expect(parseUntil('x', 'UTC')).toBeNull();
    });
});

describe('parseBound', () => {
    test('reads references', () => {
        expect(parseBound('A.start', 'UTC', 'from')).toEqual({
            ref: 'A',
            at: 'start',
        });
        expect(parseBound('Task 0', 'UTC', 'from')).toEqual({
            ref: 'Task 0',
            at: 'end',
        });
        expect(parseBound('v1.2.end', 'UTC', 'from')).toEqual({
            ref: 'v1.2',
            at: 'end',
        });
        expect(parseBound('v1.2', 'UTC', 'from')).toEqual({
            ref: 'v1.2',
            at: 'end',
        });
        expect(parseBound('', 'UTC', 'from')).toBeNull();
        expect(parseBound(5, 'UTC', 'from')).toBeNull();
    });

    test('reads times by side', () => {
        expect(parseBound('2026-03-06', 'UTC', 'from').toString()).toBe(
            '2026-03-06T00:00:00Z',
        );
        expect(parseBound('2026-03-06', 'UTC', 'until').toString()).toBe(
            '2026-03-07T00:00:00Z',
        );
    });
});

describe('format', () => {
    test('formatTime', () => {
        expect(formatTime(parseTime('2026-03-05 10:30', tz), tz)).toBe(
            '2026-03-05T10:30',
        );
        expect(formatTime(parseTime('2026-03-05', tz), tz)).toBe('2026-03-05');
        expect(formatTime(parseTime('2026-03-05 10:30:15', tz), tz)).toBe(
            '2026-03-05T10:30:15',
        );
    });

    test('formatUntil round-trips parseUntil', () => {
        expect(formatUntil(parseUntil('2026-03-06', tz), tz)).toBe(
            '2026-03-06',
        );
        expect(formatUntil(parseUntil('2026-03-06 18:00', tz), tz)).toBe(
            '2026-03-06T18:00',
        );
    });

    test('formatBound', () => {
        expect(formatBound({ ref: 'A', at: 'start' }, tz, 'from')).toBe(
            'A.start',
        );
        const midnight = parseTime('2026-03-05', tz);
        expect(formatBound(midnight, tz, 'from')).toBe('2026-03-05');
        expect(formatBound(midnight, tz, 'until')).toBe('2026-03-04');
    });

    test('formatEffort', () => {
        expect(formatEffort(Temporal.Duration.from('P1DT2H'))).toBe('1d 2h');
        expect(formatEffort(Temporal.Duration.from('P1Y2M3W'))).toBe(
            '1y 2mo 3w',
        );
        expect(formatEffort(Temporal.Duration.from('PT90M'))).toBe('90min');
    });
});
