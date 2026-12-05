import { describe, expect, test } from 'vitest';
import { resolveHighlights, shadeRects } from '../../src/render/shades.js';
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
