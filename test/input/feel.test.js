import { describe, expect, test } from 'vitest';
import { magnetic, rubber, snapStepPx } from '../../src/input/feel.js';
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

    test('barely moves near the snap point', () => {
        expect(magnetic(snapX + 0.5, snapX, stepPx) - snapX).toBeLessThan(0.05);
    });
});

describe('rubber', () => {
    test('is odd and zero at zero', () => {
        expect(rubber(0)).toBe(0);
        expect(rubber(-30)).toBe(-rubber(30));
    });

    test('damps and stays below the reach', () => {
        expect(rubber(10)).toBeLessThan(10);
        expect(rubber(1e6)).toBeLessThan(120 + 1e-6);
    });

    test('is monotone', () => {
        let last = 0;
        for (const d of [1, 5, 20, 80, 300, 2000]) {
            expect(rubber(d)).toBeGreaterThan(last);
            last = rubber(d);
        }
    });
});

describe('snapStepPx', () => {
    test('returns the distance between snap points', () => {
        const dayMs = 86400000;
        const xToSnapped = (px) =>
            Temporal.Instant.fromEpochMilliseconds(
                Math.round(px / 45) * 45 * dayMs,
            );
        expect(Math.abs(snapStepPx(xToSnapped, 90) - 45)).toBeLessThanOrEqual(
            0.5,
        );
    });
});
