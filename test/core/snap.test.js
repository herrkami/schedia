import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { snap } from '../../src/core/snap.js';

const at = (iso) => Temporal.Instant.from(iso);
const snapped = (iso, duration, timeZone = 'UTC') =>
    snap(at(iso), Temporal.Duration.from(duration), timeZone).toString();

describe('snap', () => {
    test('rounds time units with an increment that divides the next unit', () => {
        expect(snapped('2026-03-02T10:20:00Z', 'PT15M')).toBe(
            '2026-03-02T10:15:00Z',
        );
        expect(snapped('2026-03-02T10:20:00Z', 'PT1H')).toBe(
            '2026-03-02T10:00:00Z',
        );
        expect(snapped('2026-03-02T10:40:00Z', 'PT1H')).toBe(
            '2026-03-02T11:00:00Z',
        );
    });

    test('rounds half up', () => {
        expect(snapped('2026-03-02T10:30:00Z', 'PT1H')).toBe(
            '2026-03-02T11:00:00Z',
        );
    });

    test('1d rounds to local midnight', () => {
        expect(snapped('2026-03-02T14:00:00Z', 'P1D')).toBe(
            '2026-03-03T00:00:00Z',
        );
    });

    test('1d follows the time zone across a DST change', () => {
        expect(snapped('2026-03-29T11:00:00Z', 'P1D', 'Europe/Berlin')).toBe(
            '2026-03-29T22:00:00Z',
        );
    });

    test('7d rounds to the nearest Monday', () => {
        // 2026-03-06 is a Friday, 03-03 a Tuesday
        expect(snapped('2026-03-06T00:00:00Z', 'P7D')).toBe(
            '2026-03-09T00:00:00Z',
        );
        expect(snapped('2026-03-03T00:00:00Z', 'P7D')).toBe(
            '2026-03-02T00:00:00Z',
        );
        expect(snapped('2026-03-03T00:00:00Z', 'P1W')).toBe(
            '2026-03-02T00:00:00Z',
        );
    });

    test('1mo rounds to the first of the nearest month', () => {
        expect(snapped('2026-03-20T00:00:00Z', 'P1M')).toBe(
            '2026-04-01T00:00:00Z',
        );
        expect(snapped('2026-03-10T00:00:00Z', 'P30D')).toBe(
            '2026-03-01T00:00:00Z',
        );
    });

    test('1y rounds to the nearest Jan 1', () => {
        expect(snapped('2026-09-01T00:00:00Z', 'P1Y')).toBe(
            '2027-01-01T00:00:00Z',
        );
        expect(snapped('2026-02-01T00:00:00Z', 'P1Y')).toBe(
            '2026-01-01T00:00:00Z',
        );
    });

    test('other durations use the largest unit that divides them', () => {
        expect(snapped('2026-03-02T14:00:00Z', 'P3D')).toBe(
            snapped('2026-03-02T14:00:00Z', 'P1D'),
        );
        expect(snapped('2026-03-02T10:40:00Z', 'PT5H')).toBe(
            '2026-03-02T11:00:00Z',
        );
        expect(snapped('2026-03-02T10:40:00Z', 'PT90M')).toBe(
            '2026-03-02T10:40:00Z',
        );
    });

    test('a zero duration leaves the instant unchanged', () => {
        expect(snapped('2026-03-02T10:20:30Z', 'PT0S')).toBe(
            '2026-03-02T10:20:30Z',
        );
    });

    test('whole-day hour durations snap like days', () => {
        expect(snapped('2026-03-02T14:00:00Z', 'PT24H')).toBe(
            '2026-03-03T00:00:00Z',
        );
        expect(snapped('2026-03-02T14:00:00Z', 'PT48H')).toBe(
            '2026-03-03T00:00:00Z',
        );
    });

    test('multi-hour snap in Berlin is a fixed point across the spring gap', () => {
        const once = snap(
            at('2026-03-29T00:03:51Z'),
            Temporal.Duration.from('PT2H'),
            'Europe/Berlin',
        );
        expect(
            snap(once, Temporal.Duration.from('PT2H'), 'Europe/Berlin'),
        ).toEqual(once);
    });

    test('snap is idempotent around the 2026 Berlin transitions', () => {
        for (const start of ['2026-03-28T22:00:00Z', '2026-10-24T21:00:00Z']) {
            for (const duration of ['PT30M', 'PT1H', 'PT2H']) {
                const d = Temporal.Duration.from(duration);
                for (let i = 0; i < 24 * 7; i++) {
                    const x = at(start).add({ minutes: i * 17 });
                    const once = snap(x, d, 'Europe/Berlin');
                    expect(snap(once, d, 'Europe/Berlin').toString()).toBe(
                        once.toString(),
                    );
                }
            }
        }
    });

    test('snaps to the nearest occurrence in the fall-back hour', () => {
        // 02:00 local occurs at 00:00Z and again at 01:00Z
        expect(snapped('2026-10-25T00:50:00Z', 'PT1H', 'Europe/Berlin')).toBe(
            '2026-10-25T01:00:00Z',
        );
    });
});
