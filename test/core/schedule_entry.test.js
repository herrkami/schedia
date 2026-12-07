import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { State } from '../../src/core/state.js';
import { lateProblems, scheduleEntry } from '../../src/core/schedule_entry.js';

const day = (md) => Temporal.Instant.from(`2026-${md}T00:00:00Z`);
const P1D = Temporal.Duration.from('P1D');

const plannedSlot = (index, start = {}) => ({
    id: `X#${index}`,
    effort: P1D,
    start: { earliest: [], latest: [], ...start },
    end: { earliest: [], latest: [] },
});

describe('scheduleEntry', () => {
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
        };

        const { scheduled, problems } = scheduleEntry(
            state,
            entry,
            () => limits,
        );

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
        });

        const { scheduled } = scheduleEntry(state, entry, limitsOf);

        expect(scheduled.map(({ start }) => start)).toEqual([
            day('03-02'),
            day('03-03'),
        ]);
    });

    test('lateProblems reports each missed latest limit once scheduled', () => {
        const entry = {
            id: 'X',
            kind: 'task',
            planned: [
                {
                    ...plannedSlot(0, { latest: [day('03-01')] }),
                    end: { earliest: [], latest: [day('03-02')] },
                },
            ],
            scheduled: [
                { planned: 'X#0', start: day('03-02'), end: day('03-03') },
            ],
            progress: 0,
        };

        const problems = lateProblems(state, entry, (limit) => limit);

        expect(problems.map(({ message }) => message)).toEqual([
            'X starts 1d after its limit 2026-03-01',
            'X ends 1d after its limit 2026-03-02',
        ]);
    });

    test('an entry without PlannedSlots schedules nothing', () => {
        const entry = { id: 'X', kind: 'task', planned: [], progress: 0 };
        expect(scheduleEntry(state, entry, () => ({}))).toEqual({
            scheduled: [],
            problems: [],
        });
    });
});
