import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import {
    formatBound,
    formatEffort,
    formatTime,
    parseBound,
    parseTime,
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

describe('parseBound', () => {
    test('reads references', () => {
        expect(parseBound('A.start', 'UTC')).toEqual({
            ref: 'A',
            at: 'start',
        });
        expect(parseBound('Task 0', 'UTC')).toEqual({
            ref: 'Task 0',
            at: 'end',
        });
        expect(parseBound('v1.2.end', 'UTC')).toEqual({
            ref: 'v1.2',
            at: 'end',
        });
        expect(parseBound('v1.2', 'UTC')).toEqual({
            ref: 'v1.2',
            at: 'end',
        });
        expect(parseBound('', 'UTC')).toBeNull();
        expect(parseBound(5, 'UTC')).toBeNull();
    });

    test('until is exclusive: a date is its start of day', () => {
        expect(parseBound('2026-03-06', 'UTC').toString()).toBe(
            '2026-03-06T00:00:00Z',
        );
        expect(formatBound(parseBound('2026-03-06', 'UTC'), 'UTC')).toBe(
            '2026-03-06',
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

    test('formatBound', () => {
        expect(formatBound({ ref: 'A', at: 'start' }, tz)).toBe('A.start');
        const midnight = parseTime('2026-03-05', tz);
        expect(formatBound(midnight, tz)).toBe('2026-03-05');
    });

    test('formatEffort', () => {
        expect(formatEffort(Temporal.Duration.from('P1DT2H'))).toBe('1d 2h');
        expect(formatEffort(Temporal.Duration.from('P1Y2M3W'))).toBe(
            '1y 2mo 3w',
        );
        expect(formatEffort(Temporal.Duration.from('PT90M'))).toBe('90min');
    });
});
