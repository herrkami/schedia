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
