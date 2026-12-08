import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { formatLimit, parseLimit, parseTime } from '../../src/spec/values.js';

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

const duration = (iso) => Temporal.Duration.from(iso);
const dependency = (
    ref,
    edge,
    side = 'after',
    offset = 'PT0S',
    offsetIn = null,
) => ({
    ref,
    edge,
    side,
    offset: duration(offset),
    offsetIn,
});

describe('parseLimit', () => {
    test.each([
        ['design.end', dependency('design', 'end')],
        ['design.start', dependency('design', 'start')],
        ['design', dependency('design', 'end')],
        ['v1.2.end', dependency('v1.2', 'end')],
        ['v1.2', dependency('v1.2', 'end')],
        ['1d after design.end', dependency('design', 'end', 'after', 'P1D')],
        [
            '1d before launch.start',
            dependency('launch', 'start', 'before', 'P1D'),
        ],
        ['1d after design', dependency('design', 'end', 'after', 'P1D')],
        ['1d before design', dependency('design', 'start', 'before', 'P1D')],
        ['1d 2h after A.end', dependency('A', 'end', 'after', 'P1DT2H')],
        ['0d after A.start', dependency('A', 'start')],
    ])('reads the dependency string %s', (text, expected) => {
        expect(parseLimit(text, 'UTC')).toEqual(expected);
    });

    test('reads dependency objects', () => {
        expect(
            parseLimit({ after: 'design.end', offset: '1d' }, 'UTC'),
        ).toEqual(dependency('design', 'end', 'after', 'P1D'));
        expect(parseLimit({ before: 'launch' }, 'UTC')).toEqual(
            dependency('launch', 'start', 'before'),
        );
        expect(
            parseLimit({ after: 'A', offset: duration('PT3H') }, 'UTC'),
        ).toEqual(dependency('A', 'end', 'after', 'PT3H'));
        expect(
            parseLimit(
                {
                    before: 'launch.start',
                    offset: { duration: '1d', in: 'office' },
                },
                'UTC',
            ),
        ).toEqual(dependency('launch', 'start', 'before', 'P1D', 'office'));
    });

    test.each([
        ['-1d after A.end'],
        ['-P1D after A.end'],
        ['1mo after A.end'],
        ['x after A.end'],
        [''],
        [5],
        [null],
        [{}],
        [{ after: 'A.end', before: 'B.start' }],
        [{ after: 'A.end', offset: '-1d' }],
        [{ after: 'A.end', offset: '1y' }],
        [{ after: 'A.end', offset: { duration: '1d' } }],
        [{ after: 'A.end', offset: 5 }],
        [{ after: 5 }],
        [{ after: 'A.end', offsett: '1d' }],
        [{ after: 'A.end', offset: { duration: '1d', in: 'office', of: 'x' } }],
        ['1d after 2026-12-08'],
        ['1d before 2026-12-08.start'],
        [{ after: '2026-12-08' }],
    ])('rejects %j', (value) => {
        expect(parseLimit(value, 'UTC')).toBeNull();
    });

    test('a date is its start of day', () => {
        expect(parseLimit('2026-03-06', 'UTC').toString()).toBe(
            '2026-03-06T00:00:00Z',
        );
        expect(formatLimit(parseLimit('2026-03-06', 'UTC'), 'UTC')).toBe(
            '2026-03-06',
        );
    });
});

describe('formatLimit', () => {
    test.each([
        [dependency('A', 'start'), 'A.start'],
        [dependency('A', 'end', 'after', 'P2D'), '2d after A.end'],
        [dependency('A', 'end', 'before', 'P1D'), '1d before A.end'],
        [dependency('A', 'start', 'before'), { before: 'A.start' }],
        [
            dependency('A', 'end', 'after', 'P1D', 'office'),
            { after: 'A.end', offset: { duration: '1d', in: 'office' } },
        ],
        [
            dependency('A', 'end', 'after', 'PT0S', 'office'),
            { after: 'A.end', offset: { duration: '0h', in: 'office' } },
        ],
    ])('writes %j as %j', (limit, expected) => {
        expect(formatLimit(limit, tz)).toEqual(expected);
    });

    test('writes a time as a spec does', () => {
        expect(formatLimit(parseTime('2026-03-05', tz), tz)).toBe('2026-03-05');
    });
});

test('a zero offset in a TimeSet survives a round trip', () => {
    const spec = { after: 'A.end', offset: { duration: '0h', in: 'office' } };
    expect(formatLimit(parseLimit(spec, tz), tz)).toEqual(spec);
});
