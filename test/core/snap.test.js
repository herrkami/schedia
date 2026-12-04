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
        // 2026-03-05 is a Thursday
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
});
