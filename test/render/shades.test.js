import { describe, expect, test } from 'vitest';
import {
    isOutsideRange,
    mergedShadeRange,
    resolveHighlights,
    shadeRects,
} from '../../src/render/shades.js';
import { Temporal } from '../../src/time/temporal_utils.js';
import { TimeSet } from '../../src/time/time_set.js';

const at = (iso) => Temporal.Instant.from(iso);
const iv = (start, end) => ({ start: at(start), end: at(end) });
const dateToX = (t) => Number(t.epochMilliseconds / 3_600_000); // 1 px per hour

describe('shadeRects', () => {
    test('one rect per Interval', () =>
        expect(
            shadeRects([iv('2026-01-01T00:00Z', '2026-01-01T02:00Z')], dateToX),
        ).toEqual([
            {
                x: dateToX(at('2026-01-01T00:00Z')),
                width: 2,
                start: at('2026-01-01T00:00Z'),
            },
        ]));

    test('narrower than 1 px is skipped', () =>
        expect(
            shadeRects([iv('2026-01-01T00:00Z', '2026-01-01T00:30Z')], dateToX),
        ).toEqual([]));
});

describe('resolveHighlights', () => {
    const weekend = TimeSet.of([iv('2026-01-03T00:00Z', '2026-01-05T00:00Z')]);
    const timeSets = new Map([['weekend', weekend]]);

    test('resolves a known id and keeps color and label', () =>
        expect(
            resolveHighlights(
                [{ timeSet: 'weekend', color: 'red', label: 'Weekend' }],
                timeSets,
            ),
        ).toEqual([
            { index: 0, timeSet: weekend, color: 'red', label: 'Weekend' },
        ]));

    test('unknown id is dropped', () =>
        expect(
            resolveHighlights([{ timeSet: 'nope', color: 'red' }], timeSets),
        ).toEqual([]));

    test('no timeSets or no highlights resolve to nothing', () => {
        expect(
            resolveHighlights(
                [{ timeSet: 'weekend', color: 'red' }],
                undefined,
            ),
        ).toEqual([]);
        expect(resolveHighlights(undefined, timeSets)).toEqual([]);
    });
});

describe('shade lifecycle', () => {
    const shade = (from, to) => ({ epochMs: from, endMs: to });

    test('a shade straddling the left edge is kept', () =>
        expect(isOutsideRange(shade(0, 100), 50, 200)).toBe(false));
    test('a shade wholly outside is removed', () => {
        expect(isOutsideRange(shade(0, 40), 50, 200)).toBe(true);
        expect(isOutsideRange(shade(250, 300), 50, 200)).toBe(true);
    });
    test('a point element is outside when its time is', () => {
        expect(isOutsideRange({ epochMs: 10 }, 50, 200)).toBe(true);
        expect(isOutsideRange({ epochMs: 60 }, 50, 200)).toBe(false);
    });

    test('a new range merges with overlapping shades only', () => {
        const shades = [shade(0, 60), shade(300, 400)];
        expect(mergedShadeRange(shades, 50, 200)).toEqual({ from: 0, to: 200 });
    });
    test('without overlapping shades the range is unchanged', () =>
        expect(mergedShadeRange([shade(300, 400)], 50, 200)).toEqual({
            from: 50,
            to: 200,
        }));
});
