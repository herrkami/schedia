import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { TimeSet } from '../../src/time/time_set.js';

const at = (iso) => Temporal.Instant.from(iso);
const iv = (a, b) => ({ start: at(a), end: at(b) });
const A = TimeSet.of([[at('2026-01-01T00:00Z'), at('2026-01-03T00:00Z')]]);
const B = TimeSet.of([iv('2026-01-02T00:00Z', '2026-01-04T00:00Z')]);
const R = [at('2025-12-01T00:00Z'), at('2026-02-01T00:00Z')];

describe('TimeSet', () => {
    test('union merges overlapping', () =>
        expect(A.union(B).intervals(...R)).toEqual([
            iv('2026-01-01T00:00Z', '2026-01-04T00:00Z'),
        ]));
    test('intersection', () =>
        expect(A.intersection(B).intervals(...R)).toEqual([
            iv('2026-01-02T00:00Z', '2026-01-03T00:00Z'),
        ]));
    test('difference', () =>
        expect(A.difference(B).intervals(...R)).toEqual([
            iv('2026-01-01T00:00Z', '2026-01-02T00:00Z'),
        ]));
    test('touching Intervals merge', () =>
        expect(
            TimeSet.of([
                iv('2026-01-01T00:00Z', '2026-01-02T00:00Z'),
                iv('2026-01-02T00:00Z', '2026-01-03T00:00Z'),
            ]).intervals(...R),
        ).toEqual([iv('2026-01-01T00:00Z', '2026-01-03T00:00Z')]));
    test('clipped to the range', () =>
        expect(
            A.intervals(at('2026-01-02T00:00Z'), at('2026-01-05T00:00Z')),
        ).toEqual([iv('2026-01-02T00:00Z', '2026-01-03T00:00Z')]));
    test('always and never identities', () => {
        expect(TimeSet.always.intervals(...R)).toEqual([
            { start: R[0], end: R[1] },
        ]);
        expect(TimeSet.never.intervals(...R)).toEqual([]);
        expect(A.union(TimeSet.never).intervals(...R)).toEqual(
            A.intervals(...R),
        );
        expect(A.intersection(TimeSet.always).intervals(...R)).toEqual(
            A.intervals(...R),
        );
        expect(
            TimeSet.always
                .difference(A)
                .difference(TimeSet.always.difference(A))
                .intervals(...R),
        ).toEqual([]);
    });
    test('contains is half-open', () => {
        expect(A.contains(at('2026-01-01T00:00Z'))).toBe(true);
        expect(A.contains(at('2026-01-03T00:00Z'))).toBe(false);
    });
    test('structure is readable', () => {
        const u = A.union(B);
        expect(u.op).toBe('union');
        expect(u.args).toHaveLength(2);
        expect(u.args[0]).toBe(A);
        expect(u.args[1]).toBe(B);
    });
    test('equal sets give equal lists', () =>
        expect(A.union(B).intervals(...R)).toEqual(B.union(A).intervals(...R)));
    test('of rejects empty and reversed Intervals', () => {
        expect(() =>
            TimeSet.of([iv('2026-01-01T00:00Z', '2026-01-01T00:00Z')]),
        ).toThrow(RangeError);
        expect(() =>
            TimeSet.of([iv('2026-01-02T00:00Z', '2026-01-01T00:00Z')]),
        ).toThrow(RangeError);
    });
    test('variadic operands and difference with a gap', () => {
        const C = TimeSet.of([iv('2026-01-10T00:00Z', '2026-01-11T00:00Z')]);
        expect(A.union(B, C).intervals(...R)).toEqual([
            iv('2026-01-01T00:00Z', '2026-01-04T00:00Z'),
            iv('2026-01-10T00:00Z', '2026-01-11T00:00Z'),
        ]);
        const hole = TimeSet.of([iv('2026-01-05T00:00Z', '2026-01-06T00:00Z')]);
        expect(
            TimeSet.of([iv('2026-01-01T00:00Z', '2026-01-10T00:00Z')])
                .difference(hole)
                .intervals(...R),
        ).toEqual([
            iv('2026-01-01T00:00Z', '2026-01-05T00:00Z'),
            iv('2026-01-06T00:00Z', '2026-01-10T00:00Z'),
        ]);
    });
    test('empty or reversed range gives no Intervals', () =>
        expect(A.intervals(R[1], R[0])).toEqual([]));
});

describe('TimeSet.weekly', () => {
    const office = TimeSet.weekly(
        {
            mon: [
                ['09:00', '12:30'],
                ['13:30', '17:30'],
            ],
            fri: [['09:00', '24:00']],
        },
        'Europe/Berlin',
    );

    test('weekly in its own zone', () =>
        // Mon 2026-12-07; Berlin is UTC+1 in winter
        expect(
            office.intervals(at('2026-12-07T00:00Z'), at('2026-12-08T00:00Z')),
        ).toEqual([
            iv('2026-12-07T08:00Z', '2026-12-07T11:30Z'),
            iv('2026-12-07T12:30Z', '2026-12-07T16:30Z'),
        ]));
    test("'24:00' ends at next midnight", () =>
        expect(
            office.intervals(at('2026-12-11T00:00Z'), at('2026-12-13T00:00Z')),
        ).toEqual([iv('2026-12-11T08:00Z', '2026-12-11T23:00Z')]));
    test('across DST: wall clock kept', () =>
        // Mon 2026-03-30, after the spring change Berlin is UTC+2
        expect(
            office.intervals(
                at('2026-03-30T00:00Z'),
                at('2026-03-31T00:00Z'),
            )[0],
        ).toEqual(iv('2026-03-30T07:00Z', '2026-03-30T10:30Z')));
    test('no horizon', () => {
        expect(office.contains(at('2126-12-09T09:00Z'))).toBe(true); // a Monday 10:00 Berlin
        expect(office.contains(at('1926-12-06T09:00Z'))).toBe(true); // a Monday 10:00 Berlin
    });
    test('a Monday interval starting before the range is clipped', () =>
        expect(
            office.intervals(at('2026-12-07T10:00Z'), at('2026-12-07T12:00Z')),
        ).toEqual([iv('2026-12-07T10:00Z', '2026-12-07T11:30Z')]));
    test('invalid weekly input throws', () => {
        expect(() => TimeSet.weekly({ xyz: [] }, 'UTC')).toThrow(RangeError);
        expect(() =>
            TimeSet.weekly({ mon: [['10:00', '09:00']] }, 'UTC'),
        ).toThrow(RangeError);
        expect(() =>
            TimeSet.weekly({ mon: [['24:00', '24:00']] }, 'UTC'),
        ).toThrow(RangeError);
        expect(() =>
            TimeSet.weekly({ mon: [['9:00', '10:00']] }, 'UTC'),
        ).toThrow(RangeError);
        expect(() =>
            TimeSet.weekly({ mon: [['24:00', '25:00']] }, 'UTC'),
        ).toThrow(RangeError);
    });
    test('keeps days as given', () => {
        const days = { mon: [['09:00', '10:00']] };
        const set = TimeSet.weekly(days, 'UTC');
        expect(set.op).toBe('weekly');
        expect(set.args[0].days).toBe(days);
        expect(set.args[0].timeZone).toBe('UTC');
    });
    test('weekly combines with Interval lists', () => {
        const christmas = TimeSet.of([
            iv('2026-12-24T23:00Z', '2026-12-27T23:00Z'),
        ]);
        expect(
            office.difference(christmas).contains(at('2026-12-25T09:00Z')),
        ).toBe(false);
    });
});
