import { describe, expect, test } from 'vitest';
import { progressAt, progressEnd } from '../../src/render/progress.js';
import { Temporal } from '../../src/time/temporal_utils.js';

const at = (iso) => Temporal.Instant.from(iso);
const slots = [
    {
        planned: 'A#0',
        start: at('2026-12-04T09:00Z'),
        end: at('2026-12-04T17:00Z'),
    },
    {
        planned: 'A#0',
        start: at('2026-12-07T09:00Z'),
        end: at('2026-12-07T17:00Z'),
    },
];

describe('progressEnd', () => {
    test('half the effort ends at the first slot end', () =>
        expect(progressEnd(slots, 50)).toEqual(at('2026-12-04T17:00Z')));
    test('75 % is inside the second slot', () =>
        expect(progressEnd(slots, 75)).toEqual(at('2026-12-07T13:00Z')));
    test('0 and 100', () => {
        expect(progressEnd(slots, 0)).toEqual(at('2026-12-04T09:00Z'));
        expect(progressEnd(slots, 100)).toEqual(at('2026-12-07T17:00Z'));
    });
});

describe('progressAt', () => {
    test('inverse', () =>
        expect(progressAt(slots, at('2026-12-07T13:00Z'))).toBe(75));
    test('a gap maps to the end of the slot before', () =>
        expect(progressAt(slots, at('2026-12-05T12:00Z'))).toBe(50));
    test('outside the bar clamps', () => {
        expect(progressAt(slots, at('2026-12-01T00:00Z'))).toBe(0);
        expect(progressAt(slots, at('2026-12-09T00:00Z'))).toBe(100);
    });
    test('no ScheduledSlots', () =>
        expect(progressAt([], at('2026-12-01T00:00Z'))).toBe(0));
});
