import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { State } from '../../src/core/state.js';
import { placeEntry } from '../../src/core/placement.js';

const day = (md) => Temporal.Instant.from(`2026-${md}T00:00:00Z`);
const P1D = Temporal.Duration.from('P1D');

const plannedSlot = (index, start = {}) => ({
    id: `X#${index}`,
    effort: P1D,
    start: { earliest: [], latest: [], ...start },
    end: { earliest: [], latest: [] },
});

describe('placeEntry', () => {
    const state = new State({ timeZone: 'UTC' });

    test('as late as possible, a PlannedSlot ends where the next one starts', () => {
        const entry = {
            id: 'X',
            kind: 'task',
            planned: [plannedSlot(0), plannedSlot(1)],
            progress: 0,
        };
        const limits = {
            endLatest: day('03-20'),
            startLatestLimits: [],
            endLatestLimits: [],
        };

        const { scheduled, problems } = placeEntry(state, entry, () => limits);

        expect(problems).toEqual([]);
        expect(scheduled.map(({ start }) => start)).toEqual([
            day('03-18'),
            day('03-19'),
        ]);
    });

    test('as early as possible, a PlannedSlot starts where the previous one ends', () => {
        const entry = {
            id: 'X',
            kind: 'task',
            planned: [
                plannedSlot(0, { earliest: [day('03-02')] }),
                plannedSlot(1),
            ],
            progress: 0,
        };
        const limitsOf = (planned) => ({
            earliestStart: planned.id === 'X#0' ? day('03-02') : undefined,
            startLatestLimits: [],
            endLatestLimits: [],
        });

        const { scheduled } = placeEntry(state, entry, limitsOf);

        expect(scheduled.map(({ start }) => start)).toEqual([
            day('03-02'),
            day('03-03'),
        ]);
    });

    test('reports each missed latest limit of a placed PlannedSlot', () => {
        const entry = {
            id: 'X',
            kind: 'task',
            planned: [plannedSlot(0, { earliest: [day('03-02')] })],
            progress: 0,
        };
        const limits = {
            earliestStart: day('03-02'),
            startLatestLimits: [{ limit: day('03-01'), instant: day('03-01') }],
            endLatestLimits: [{ limit: day('03-02'), instant: day('03-02') }],
        };

        const { problems } = placeEntry(state, entry, () => limits);

        expect(problems.map(({ message }) => message)).toEqual([
            'X starts 1d after its limit 2026-03-01',
            'X ends 1d after its limit 2026-03-02',
        ]);
    });
});
