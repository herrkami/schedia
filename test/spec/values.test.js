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
const anchor = (ref, edge, side = 'after', gap = 'PT0S', gapIn = null) => ({
    ref,
    edge,
    side,
    gap: duration(gap),
    gapIn,
});

describe('parseLimit', () => {
    test.each([
        ['design.end', anchor('design', 'end')],
        ['design.start', anchor('design', 'start')],
        ['design', anchor('design', 'end')],
        ['v1.2.end', anchor('v1.2', 'end')],
        ['v1.2', anchor('v1.2', 'end')],
        ['1d after design.end', anchor('design', 'end', 'after', 'P1D')],
        ['1d before launch.start', anchor('launch', 'start', 'before', 'P1D')],
        ['1d after design', anchor('design', 'end', 'after', 'P1D')],
        ['1d before design', anchor('design', 'start', 'before', 'P1D')],
        ['1d 2h after A.end', anchor('A', 'end', 'after', 'P1DT2H')],
        ['0d after A.start', anchor('A', 'start')],
    ])('reads the anchor string %s', (text, expected) => {
        expect(parseLimit(text, 'UTC')).toEqual(expected);
    });

    test('reads anchor objects', () => {
        expect(parseLimit({ after: 'design.end', gap: '1d' }, 'UTC')).toEqual(
            anchor('design', 'end', 'after', 'P1D'),
        );
        expect(parseLimit({ before: 'launch' }, 'UTC')).toEqual(
            anchor('launch', 'start', 'before'),
        );
        expect(
            parseLimit({ after: 'A', gap: duration('PT3H') }, 'UTC'),
        ).toEqual(anchor('A', 'end', 'after', 'PT3H'));
        expect(
            parseLimit(
                {
                    before: 'launch.start',
                    gap: { duration: '1d', in: 'office' },
                },
                'UTC',
            ),
        ).toEqual(anchor('launch', 'start', 'before', 'P1D', 'office'));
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
        [{ after: 'A.end', gap: '-1d' }],
        [{ after: 'A.end', gap: '1y' }],
        [{ after: 'A.end', gap: { duration: '1d' } }],
        [{ after: 'A.end', gap: 5 }],
        [{ after: 5 }],
        [{ after: 'A.end', gapp: '1d' }],
        [{ after: 'A.end', gap: { duration: '1d', in: 'office', of: 'x' } }],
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
        [anchor('A', 'start'), 'A.start'],
        [anchor('A', 'end', 'after', 'P2D'), '2d after A.end'],
        [anchor('A', 'end', 'before', 'P1D'), '1d before A.end'],
        [anchor('A', 'start', 'before'), { before: 'A.start' }],
        [
            anchor('A', 'end', 'after', 'P1D', 'office'),
            { after: 'A.end', gap: { duration: '1d', in: 'office' } },
        ],
        [
            anchor('A', 'end', 'after', 'PT0S', 'office'),
            { after: 'A.end', gap: { duration: '0h', in: 'office' } },
        ],
    ])('writes %j as %j', (limit, expected) => {
        expect(formatLimit(limit, tz)).toEqual(expected);
    });

    test('writes a time as a spec does', () => {
        expect(formatLimit(parseTime('2026-03-05', tz), tz)).toBe('2026-03-05');
    });
});

test('a zero gap in a TimeSet survives a round trip', () => {
    const spec = { after: 'A.end', gap: { duration: '0h', in: 'office' } };
    expect(formatLimit(parseLimit(spec, tz), tz)).toEqual(spec);
});
