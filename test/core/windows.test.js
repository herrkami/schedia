import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { TimeSet } from '../../src/time/time_set.js';
import { State } from '../../src/core/state.js';
import { computeWindows } from '../../src/core/windows.js';

const at = (iso) => Temporal.Instant.from(iso);
const day = (md) => at(`2026-${md}T00:00:00Z`);
const office = TimeSet.weekly(
    Object.fromEntries(
        ['mon', 'tue', 'wed', 'thu', 'fri'].map((d) => [
            d,
            [['09:00', '17:00']],
        ]),
    ),
    'UTC',
);
const officeOptions = {
    availability: office,
    timeSets: new Map([['office', office]]),
};
const inOffice = (limit, offset) => ({
    ...limit,
    offset: Temporal.Duration.from(offset),
    offsetIn: 'office',
});

const dependency = (ref, edge, offset = 'PT0S', side = 'after') => ({
    ref,
    edge,
    side,
    offset: Temporal.Duration.from(offset),
    offsetIn: null,
});
const endOf = (ref, offset, side) => dependency(ref, 'end', offset, side);
const startOf = (ref, offset, side) => dependency(ref, 'start', offset, side);

// Edge lists default to empty.
const edges = ({ start = {}, end = {} }) => ({
    start: { earliest: [], latest: [], ...start },
    end: { earliest: [], latest: [], ...end },
});

function entry(
    id,
    {
        kind = 'task',
        effort = kind === 'task' ? 'P1D' : 'PT0S',
        ...limits
    } = {},
) {
    return {
        id,
        name: id,
        kind,
        planned: [
            {
                id: `${id}#0`,
                effort: Temporal.Duration.from(effort),
                ...edges(limits),
            },
        ],
        scheduled: [],
        progress: 0,
        display: {},
    };
}

function windowsOf(entries, options = {}) {
    const state = new State({ timeZone: 'UTC', ...options });
    state.replaceAll(entries);
    return computeWindows(state, state.order());
}

const side = (earliest, latest, earliestCause, latestCause) => ({
    earliest,
    latest,
    earliestCause,
    latestCause,
});

describe('computeWindows', () => {
    test('pushes earliests forward and pulls latests back along a chain', () => {
        const startA = day('03-02');
        const endB = day('03-05');
        const { windows, problems } = windowsOf([
            entry('A', { start: { earliest: [startA] } }),
            entry('B', {
                start: { earliest: [endOf('A')] },
                end: { latest: [endB] },
            }),
        ]);

        expect(problems).toEqual([]);
        expect(windows.get('A#0')).toEqual({
            start: side(
                day('03-02'),
                day('03-03'),
                { limit: startA },
                { id: 'B', edge: 'start' },
            ),
            end: side(
                day('03-03'),
                day('03-04'),
                { limit: startA },
                { id: 'B', edge: 'start' },
            ),
        });
        expect(windows.get('B#0').end.latest).toEqual(day('03-05'));
        expect(windows.get('B#0').end.latestCause).toEqual({ limit: endB });
    });

    test('adds the offset of an after dependency in earliest', () => {
        const { windows } = windowsOf([
            entry('A', { start: { earliest: [day('03-02')] } }),
            entry('B', { start: { earliest: [endOf('A', 'P1D')] } }),
        ]);
        expect(windows.get('B#0').start.earliest).toEqual(day('03-04'));
    });

    test('subtracts the offset of a before dependency in earliest', () => {
        const { windows } = windowsOf([
            entry('A', { start: { earliest: [day('03-02')] } }),
            entry('B', {
                start: { earliest: [endOf('A', 'P1D', 'before')] },
            }),
        ]);
        expect(windows.get('B#0').start.earliest).toEqual(day('03-02'));
    });

    describe('a dependency in latest', () => {
        const dependent = entry('B', {
            start: {
                earliest: [day('03-02')],
                latest: [endOf('A', 'P3D')],
            },
        });

        test('limits its holder only', () => {
            const draft = () =>
                entry('A', {
                    start: { earliest: [day('03-02')] },
                    end: { latest: [day('03-03')] },
                });
            const alone = windowsOf([draft()]).windows.get('A#0');
            const { windows } = windowsOf([draft(), dependent]);
            expect(windows.get('B#0').start.latest).toEqual(day('03-06'));
            expect(windows.get('A#0')).toEqual(alone);
        });

        test('to an unlimited latest leaves its holder unlimited', () => {
            const { windows } = windowsOf([
                entry('A', { start: { earliest: [day('03-02')] } }),
                dependent,
            ]);
            expect(windows.get('B#0').start.latest).toBeNull();
        });
    });

    test('measures effort in availability', () => {
        const { windows } = windowsOf(
            [
                entry('A', {
                    start: { earliest: [at('2026-03-06T09:00:00Z')] },
                    effort: 'PT16H',
                }),
            ],
            officeOptions,
        );
        expect(windows.get('A#0').end.earliest).toEqual(
            at('2026-03-09T17:00:00Z'),
        );
    });

    describe('a conflict cycle', () => {
        const draft = () => entry('A', { start: { earliest: [day('03-02')] } });
        const translateLatest = endOf('A', 'P2D');
        const translate = () =>
            entry('D', {
                start: { earliest: [endOf('A')] },
                end: { latest: [translateLatest] },
                effort: 'P3D',
            });

        test('is reported once and its latest dependency dropped', () => {
            const { problems, droppedLimits } = windowsOf([
                draft(),
                translate(),
            ]);
            expect(problems).toHaveLength(1);
            expect(problems[0].code).toBe('conflict');
            expect(problems[0].ids).toContain('D');
            expect(problems[0].message).toBe(
                'limits conflict: D.end.latest 2d after A.end, D.start.earliest A.end',
            );
            expect([...droppedLimits]).toEqual([translateLatest]);
        });

        test('leaves the dependency entry as without the conflict', () => {
            const alone = windowsOf([draft()]).windows.get('A#0');
            const { windows } = windowsOf([draft(), translate()]);
            expect(windows.get('A#0')).toEqual(alone);
            expect(windows.get('D#0').start.earliest).toEqual(day('03-03'));
            expect(windows.get('D#0').end.latest).toBeNull();
        });
    });

    test('a before dependency in latest subtracts its offset', () => {
        const { windows } = windowsOf([
            entry('A', {
                start: { earliest: [day('03-02')] },
                end: { latest: [day('03-03')] },
            }),
            entry('B', {
                start: {
                    earliest: [day('03-01')],
                    latest: [endOf('A', 'P1D', 'before')],
                },
            }),
        ]);
        expect(windows.get('B#0').start.latest).toEqual(day('03-02'));
    });

    test('a before dependency in earliest pulls its dependency edge by the offset', () => {
        const { windows } = windowsOf([
            entry('A', { start: { earliest: [day('03-02')] } }),
            entry('B', {
                start: { earliest: [endOf('A', 'P1D', 'before')] },
                end: { latest: [day('03-05')] },
            }),
        ]);
        expect(windows.get('A#0').end.latest).toEqual(day('03-05'));
    });

    test('measures an offset in its TimeSet in both passes', () => {
        const { windows } = windowsOf(
            [
                entry('A', {
                    start: { earliest: [at('2026-03-06T09:00:00Z')] },
                    effort: 'PT8H',
                }),
                entry('B', {
                    start: { earliest: [inOffice(endOf('A'), 'PT8H')] },
                    end: { latest: [at('2026-03-10T17:00:00Z')] },
                    effort: 'PT8H',
                }),
            ],
            { timeSets: officeOptions.timeSets },
        );
        expect(windows.get('B#0').start.earliest).toEqual(
            at('2026-03-09T17:00:00Z'),
        );
        expect(windows.get('A#0').end.latest).toEqual(
            at('2026-03-09T09:00:00Z'),
        );
    });

    test('a cycle that settles with availability is no conflict', () => {
        const { problems, droppedLimits } = windowsOf(
            [
                entry('A', {
                    start: { earliest: [at('2026-03-02T09:30:00Z')] },
                    effort: 'PT8H',
                }),
                entry('E', {
                    start: { earliest: [inOffice(endOf('A'), 'PT3H')] },
                    end: { latest: [endOf('A', 'PT120H')] },
                    effort: 'PT24H',
                }),
            ],
            officeOptions,
        );
        expect(problems).toEqual([]);
        expect(droppedLimits.size).toBe(0);
    });

    test('a conflict cycle shows with effort in availability', () => {
        const translateLatest = endOf('A', 'P2D');
        const { problems, droppedLimits } = windowsOf(
            [
                entry('A', {
                    start: { earliest: [at('2026-03-02T09:00:00Z')] },
                    effort: 'PT8H',
                }),
                entry('D', {
                    start: { earliest: [endOf('A')] },
                    end: { latest: [translateLatest] },
                    effort: 'PT24H',
                }),
            ],
            officeOptions,
        );
        expect(problems.map(({ code }) => code)).toEqual(['conflict']);
        expect([...droppedLimits]).toEqual([translateLatest]);
    });

    test('a fixed latest before the earliest is no conflict', () => {
        const { windows, problems, droppedLimits } = windowsOf([
            entry('A', {
                start: { earliest: [day('03-02')] },
                end: { latest: [day('03-02')] },
            }),
        ]);
        expect(problems).toEqual([]);
        expect(droppedLimits.size).toBe(0);
        const { end } = windows.get('A#0');
        expect(Temporal.Instant.compare(end.latest, end.earliest)).toBe(-1);
    });

    test('a group pulls its fixed latest end onto its child', () => {
        const { windows, problems } = windowsOf([
            entry('C', { start: { earliest: [day('03-02')] } }),
            entry('G', {
                kind: 'group',
                start: { earliest: [startOf('C')], latest: [startOf('C')] },
                end: {
                    earliest: [endOf('C')],
                    latest: [endOf('C'), day('03-10')],
                },
            }),
        ]);
        expect(problems).toEqual([]);
        expect(windows.get('C#0').end.latest).toEqual(day('03-10'));
        expect(windows.get('C#0').end.latestCause).toEqual({
            id: 'G',
            edge: 'end',
        });
        expect(windows.get('G#0').end.latest).toEqual(day('03-10'));
    });

    test('an own earliest end raises the earliest start by the effort', () => {
        const endLimit = day('03-05');
        const { windows } = windowsOf([
            entry('A', {
                start: { earliest: [day('03-01')] },
                end: { earliest: [endLimit] },
                effort: 'P2D',
            }),
        ]);
        const { start } = windows.get('A#0');
        expect(start.earliest).toEqual(day('03-03'));
        expect(start.earliestCause).toEqual({ limit: endLimit });
    });

    test('a group start is not raised by its earliest end', () => {
        const { windows } = windowsOf([
            entry('C', { start: { earliest: [day('03-02')] } }),
            entry('G', {
                kind: 'group',
                start: { earliest: [day('03-01')] },
                end: { earliest: [endOf('C')] },
            }),
        ]);
        expect(windows.get('G#0').start.earliest).toEqual(day('03-01'));
    });

    test('a latest without any limit is null, not the horizon', () => {
        const { windows } = windowsOf([
            entry('A', { start: { earliest: [day('03-02')] } }),
        ]);
        expect(windows.get('A#0').end).toEqual(
            side(day('03-03'), null, { limit: day('03-02') }, null),
        );
    });

    test('carries causes through a sequence of PlannedSlots', () => {
        const endLimit = day('03-10');
        const task = entry('A', { start: { earliest: [day('03-02')] } });
        task.planned.push({
            id: 'A#1',
            effort: Temporal.Duration.from('P1D'),
            ...edges({ end: { latest: [endLimit] } }),
        });
        const { windows } = windowsOf([task]);
        expect(windows.get('A#1').start.earliest).toEqual(day('03-03'));
        expect(windows.get('A#0').end).toEqual(
            side(
                day('03-03'),
                day('03-09'),
                { limit: day('03-02') },
                { limit: endLimit },
            ),
        );
    });

    test('gives cycle members and blocked entries no window', () => {
        const { windows } = windowsOf([
            entry('A', { start: { earliest: [endOf('B')] } }),
            entry('B', { start: { earliest: [endOf('A')] } }),
            entry('C', { start: { earliest: [endOf('B')] } }),
        ]);
        expect(windows.size).toBe(0);
    });
});
