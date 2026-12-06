import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { State } from '../../src/core/state.js';
import { placeSequentially } from '../../src/core/placement.js';

const day = (md) => Temporal.Instant.from(`2026-${md}T00:00:00Z`);
const P1D = Temporal.Duration.from('P1D');
const NONE = new Temporal.Duration();

describe('placeSequentially', () => {
    test('a later PlannedSlot without an earliest start starts its remaining effort after the previous one', () => {
        const now = day('03-05');
        const state = new State({ now, timeZone: 'UTC' });
        const planned = [0, 1].map((i) => ({
            id: `X#${i}`,
            effort: P1D,
            start: { earliest: [], latest: [] },
            end: { earliest: [], latest: [day('03-20')] },
        }));
        const entry = { id: 'X', kind: 'task', planned, progress: 0 };
        const limits = {
            latestEnd: day('03-20'),
            endLatest: [],
            done: NONE,
            remaining: P1D,
        };

        const placement = placeSequentially(state, entry, () => limits, now);

        expect(placement.scheduled.map(({ start }) => start)).toEqual([
            day('03-18'),
            day('03-19'),
        ]);
        expect(Object.fromEntries(placement.remainingEarliestStart)).toEqual({
            'X#0': now,
            'X#1': day('03-06'),
        });
    });
});
