import { describe, expect, test } from 'vitest';
import { magnetic, rubberBand, snapStepPx } from '../../src/input/feel.js';
import { Temporal } from '../../src/time/temporal_utils.js';

describe('magnetic', () => {
    const snapX = 200;
    const stepPx = 40;

    test('fixed at the snap point and at the half-way point', () => {
        expect(magnetic(snapX, snapX, stepPx)).toBe(snapX);
        expect(magnetic(snapX + stepPx / 2, snapX, stepPx)).toBeCloseTo(
            snapX + stepPx / 2,
            9,
        );
        expect(magnetic(snapX - stepPx / 2, snapX, stepPx)).toBeCloseTo(
            snapX - stepPx / 2,
            9,
        );
    });

    test('is monotone between the half-way points', () => {
        let last = -Infinity;
        for (let i = 0; i < 50; i++) {
            const shown = magnetic(
                snapX - stepPx / 2 + (i * stepPx) / 49,
                snapX,
                stepPx,
            );
            expect(shown).toBeGreaterThan(last);
            last = shown;
        }
    });

    test('pulls a quarter step in tighter than the single sine map', () => {
        const single = 0.25 - 1 / (2 * Math.PI);
        const shownT =
            (magnetic(snapX + stepPx / 4, snapX, stepPx) - snapX) / stepPx;
        expect(shownT).toBeLessThan(single);
        expect(shownT).toBeCloseTo(0.048, 3);
    });

    test('barely moves near the snap point', () => {
        expect(magnetic(snapX + 0.5, snapX, stepPx) - snapX).toBeLessThan(0.05);
    });
});

describe('rubberBand', () => {
    test('is odd and zero at zero', () => {
        expect(rubberBand(0)).toBe(0);
        expect(rubberBand(-30)).toBe(-rubberBand(30));
    });

    test('damps and stays below the reach', () => {
        expect(rubberBand(10)).toBeLessThan(10);
        expect(rubberBand(1e6)).toBeLessThan(120 + 1e-6);
    });

    test('is monotone', () => {
        let last = 0;
        for (const d of [1, 5, 20, 80, 300, 2000]) {
            expect(rubberBand(d)).toBeGreaterThan(last);
            last = rubberBand(d);
        }
    });
});

describe('snapStepPx', () => {
    const dayMs = 86400000;
    const snappingEvery = (stepPx) => (px) =>
        Temporal.Instant.fromEpochMilliseconds(Math.round(px / stepPx) * dayMs);

    test('returns the distance between snap points', () => {
        expect(
            Math.abs(snapStepPx(snappingEvery(45), 90) - 45),
        ).toBeLessThanOrEqual(0.5);
    });

    test('measures steps under 1 px', () => {
        expect(snapStepPx(snappingEvery(0.4), 2)).toBeCloseTo(0.4, 2);
    });

    test('is Infinity when nothing snaps', () => {
        const fixed = Temporal.Instant.fromEpochMilliseconds(0);
        expect(snapStepPx(() => fixed, 90)).toBe(Infinity);
    });
});
