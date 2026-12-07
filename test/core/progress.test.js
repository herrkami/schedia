import { describe, expect, test } from 'vitest';
import { effortSplit } from '../../src/core/progress.js';
import { Temporal } from '../../src/time/temporal_utils.js';

const entryWith = (progress, efforts) => ({
    id: 'A',
    progress,
    planned: efforts.map((effort, i) => ({
        id: `A#${i}`,
        effort: Temporal.Duration.from(effort),
        start: { earliest: [], latest: [] },
        end: { earliest: [], latest: [] },
    })),
});

const asStrings = (split) =>
    Object.fromEntries(
        [...split].map(([id, { done, remaining }]) => [
            id,
            { done: done.toString(), remaining: remaining.toString() },
        ]),
    );

describe('effortSplit', () => {
    test('consumes done effort in PlannedSlot order', () => {
        expect(asStrings(effortSplit(entryWith(50, ['P2D', 'P2D'])))).toEqual({
            'A#0': { done: 'P2D', remaining: 'PT0S' },
            'A#1': { done: 'PT0S', remaining: 'P2D' },
        });
    });

    test('takes done effort as a fraction of the total effort', () => {
        expect(asStrings(effortSplit(entryWith(25, ['P4D'])))).toEqual({
            'A#0': { done: 'P1D', remaining: 'P3D' },
        });
    });

    test('gives no done effort to an effort it cannot schedule', () => {
        expect(asStrings(effortSplit(entryWith(100, ['PT0S', 'P1D'])))).toEqual(
            {
                'A#0': { done: 'PT0S', remaining: 'PT0S' },
                'A#1': { done: 'P1D', remaining: 'PT0S' },
            },
        );
    });
});
