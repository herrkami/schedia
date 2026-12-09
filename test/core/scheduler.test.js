import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { State } from '../../src/core/state.js';
import { schedule } from '../../src/core/scheduler.js';
import {
    missedLatestOf,
    overdueEffortOf,
    slackOf,
} from '../../src/core/index.js';
import { TimeSet } from '../../src/time/time_set.js';

// Before every test date.
const NOW = Temporal.Instant.from('2026-01-01T00:00:00Z');

const at = (iso) => Temporal.Instant.from(iso);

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

const day = (md) => at(`2026-${md}T00:00:00Z`);
const dependency = (ref, edge, offset = 'PT0S', side = 'after') => ({
    ref,
    edge,
    side,
    offset: Temporal.Duration.from(offset),
    offsetIn: null,
});
const endOf = (ref, offset, side) => dependency(ref, 'end', offset, side);
const startOf = (ref, offset, side) => dependency(ref, 'start', offset, side);

function run(entries, timeZone = 'UTC') {
    const state = new State({ now: NOW, timeZone });
    state.replaceAll(entries);
    const result = schedule(state);
    return { state, ...result };
}

const span = (state, id) => {
    const [scheduledSlot] = state.entry(id).scheduled;
    return [scheduledSlot.start.toString(), scheduledSlot.end.toString()];
};

describe('schedule', () => {
    const chain = () => [
        entry('A', { start: { earliest: [day('03-01')] }, effort: 'P6D' }),
        entry('B', {
            start: { earliest: [day('03-05'), endOf('A')] },
            effort: 'P5D',
        }),
    ];

    test('pushes a dependent behind its dependency', () => {
        const { state, changed } = run(chain());
        expect(span(state, 'A')).toEqual([
            '2026-03-01T00:00:00Z',
            '2026-03-07T00:00:00Z',
        ]);
        expect(span(state, 'B')).toEqual([
            '2026-03-07T00:00:00Z',
            '2026-03-12T00:00:00Z',
        ]);
        expect(changed.has('B')).toBe(true);
    });

    test('moves a dependent back to its own earliest start', () => {
        const [a, b] = chain();
        const state = new State({ now: NOW });
        state.replaceAll([a, b]);
        schedule(state);
        a.planned[0].effort = Temporal.Duration.from('P1D');
        const { changed } = schedule(state);
        expect(span(state, 'B')).toEqual([
            '2026-03-05T00:00:00Z',
            '2026-03-10T00:00:00Z',
        ]);
        expect(changed.has('B')).toBe(true);
    });

    test('the latest of several dependencies wins', () => {
        const { state } = run([
            entry('A', { start: { earliest: [day('03-01')] }, effort: 'P2D' }),
            entry('C', { start: { earliest: [day('03-01')] }, effort: 'P6D' }),
            entry('B', { start: { earliest: [endOf('A'), endOf('C')] } }),
        ]);
        expect(span(state, 'B')[0]).toBe('2026-03-07T00:00:00Z');
    });

    test('a start dependency uses the start of the anchored entry', () => {
        const { state } = run([
            entry('A', { start: { earliest: [day('03-04')] }, effort: 'P6D' }),
            entry('B', { start: { earliest: [startOf('A')] } }),
        ]);
        expect(span(state, 'B')[0]).toBe('2026-03-04T00:00:00Z');
    });

    test('reports an end after its latest end as late', () => {
        const { problems } = run([
            entry('B', {
                start: { earliest: [day('03-07')] },
                effort: 'P5D',
                end: { latest: [day('03-10')] },
            }),
        ]);
        expect(problems).toHaveLength(1);
        expect(problems[0]).toMatchObject({ code: 'late', ids: ['B'] });
        expect(problems[0].message).toBe(
            'B ends 2d after its limit 2026-03-10',
        );
    });

    test('skips an unknown dependency and reports it', () => {
        const { state, problems } = run([
            entry('B', { start: { earliest: [day('03-05'), endOf('X')] } }),
        ]);
        expect(problems).toEqual([
            expect.objectContaining({ code: 'unknown-ref', ids: ['B', 'X'] }),
        ]);
        expect(span(state, 'B')[0]).toBe('2026-03-05T00:00:00Z');
    });

    test('reports one cycle problem and schedules from fixed limits', () => {
        const { state, problems } = run([
            entry('A', { start: { earliest: [day('03-01'), endOf('B')] } }),
            entry('B', { start: { earliest: [day('03-03'), endOf('A')] } }),
        ]);
        expect(problems).toHaveLength(1);
        expect(problems[0]).toMatchObject({ code: 'cycle', ids: ['A', 'B'] });
        expect(span(state, 'A')[0]).toBe('2026-03-01T00:00:00Z');
        expect(span(state, 'B')[0]).toBe('2026-03-03T00:00:00Z');
    });

    test('an entry behind a cycle is not a cycle member and follows it', () => {
        const { state, problems } = run([
            entry('A', { start: { earliest: [day('03-01'), endOf('B')] } }),
            entry('B', { start: { earliest: [day('03-03'), endOf('A')] } }),
            entry('D', { start: { earliest: [endOf('A')] } }),
        ]);
        expect(problems).toHaveLength(1);
        expect(problems[0]).toMatchObject({ code: 'cycle', ids: ['A', 'B'] });
        expect(span(state, 'D')[0]).toBe(span(state, 'A')[1]);
    });

    test('a cyclic entry still follows dependencies to scheduled entries', () => {
        const { state } = run([
            entry('P', { start: { earliest: [day('03-10')] } }),
            entry('A', {
                start: { earliest: [day('03-01'), endOf('P'), endOf('B')] },
            }),
            entry('B', { start: { earliest: [endOf('A')] } }),
        ]);
        expect(span(state, 'A')[0]).toBe('2026-03-11T00:00:00Z');
    });

    test('reports missing-limit and leaves scheduled empty', () => {
        const { state, problems } = run([
            entry('A'),
            entry('B', { start: { earliest: [endOf('A')] } }),
        ]);
        expect(state.entry('A').scheduled).toEqual([]);
        expect(state.entry('B').scheduled).toEqual([]);
        expect(problems.map((p) => [p.code, p.ids])).toEqual([
            ['missing-limit', ['A']],
            ['missing-limit', ['B']],
        ]);
    });

    test('a task with only a start latest limit ends its effort after it', () => {
        const { state, problems } = run([
            entry('A', { start: { latest: [day('03-20')] } }),
        ]);
        expect(problems).toEqual([]);
        expect(state.entry('A').window.end.latest).toEqual(day('03-21'));
        expect(span(state, 'A')).toEqual([
            '2026-03-20T00:00:00Z',
            '2026-03-21T00:00:00Z',
        ]);
    });

    test('a milestone with only a start latest limit sits at it', () => {
        const { state, problems } = run([
            entry('M', {
                kind: 'milestone',
                start: { latest: [day('03-20')] },
            }),
        ]);
        expect(problems).toEqual([]);
        expect(span(state, 'M')).toEqual([
            '2026-03-20T00:00:00Z',
            '2026-03-20T00:00:00Z',
        ]);
    });

    test('a task with only a start latest limit is scheduled from its window', () => {
        const { state, problems } = run([
            entry('A', { start: { latest: [day('03-20')] } }),
            entry('B', {
                start: { earliest: [endOf('A')] },
                end: { latest: [day('03-10')] },
            }),
        ]);
        expect(problems).toEqual([]);
        expect(span(state, 'A')).toEqual([
            '2026-03-08T00:00:00Z',
            '2026-03-09T00:00:00Z',
        ]);
    });

    test('an entry anchored to one scheduled as late as possible follows its scheduled end', () => {
        const { state } = run([
            entry('C', { end: { latest: [day('03-10')] } }),
            entry('D', { start: { earliest: [endOf('C')] } }),
        ]);
        expect(span(state, 'D')[0]).toBe('2026-03-10T00:00:00Z');
    });

    test('a missed start latest limit is late', () => {
        const { problems } = run([
            entry('B', {
                start: { earliest: [day('03-05')], latest: [day('03-04')] },
            }),
        ]);
        expect(problems).toEqual([
            {
                code: 'late',
                message: 'B starts 1d after its limit 2026-03-04',
                ids: ['B'],
                limit: day('03-04'),
                edge: 'start',
            },
        ]);
    });

    test('writes the window of the first start and the last end', () => {
        const { state } = run([
            twoPlanned('X', [
                { effort: 'P1D', start: { earliest: [day('03-02')] } },
                { effort: 'P1D', end: { latest: [day('03-10')] } },
            ]),
        ]);
        const { start, end } = state.entry('X').window;
        expect(start.earliest).toEqual(day('03-02'));
        expect(start.latest).toEqual(day('03-08'));
        expect(end.earliest).toEqual(day('03-04'));
        expect(end.latest).toEqual(day('03-10'));
        expect(end.latestCause).toEqual({ limit: day('03-10') });
    });

    test('cycle members get no window', () => {
        const { state } = run([
            entry('A', { start: { earliest: [day('03-01'), endOf('B')] } }),
            entry('B', { start: { earliest: [endOf('A')] } }),
        ]);
        expect(state.entry('A').window).toBe(null);
        expect(state.entry('B').window).toBe(null);
    });

    test('a second run reports no change', () => {
        const { state } = run(chain());
        expect(schedule(state).changed.size).toBe(0);
    });

    test('an empty state yields nothing', () => {
        expect(run([])).toMatchObject({ changed: new Set(), problems: [] });
    });

    test('counts effort as exact time across DST', () => {
        const { state } = run(
            [
                entry('A', {
                    start: { earliest: [at('2026-03-28T23:00:00Z')] },
                    effort: 'P1D',
                }),
            ],
            'Europe/Berlin',
        );
        expect(span(state, 'A')).toEqual([
            '2026-03-28T23:00:00Z',
            '2026-03-29T23:00:00Z',
        ]);
    });
});

describe('schedule with availability', () => {
    const weekdays = TimeSet.weekly(
        Object.fromEntries(
            ['mon', 'tue', 'wed', 'thu', 'fri'].map((d) => [
                d,
                [['09:00', '17:00']],
            ]),
        ),
        'UTC',
    );
    function scheduled(entries, availability = TimeSet.always) {
        const state = new State({ now: NOW, timeZone: 'UTC', availability });
        state.replaceAll(entries);
        return { state, ...schedule(state) };
    }

    test('effort across a weekend gives two ScheduledSlots', () => {
        const { state } = scheduled(
            [
                entry('A', {
                    effort: 'PT16H',
                    start: { earliest: [at('2026-12-04T09:00Z')] },
                }),
            ],
            weekdays,
        );
        expect(state.entry('A').scheduled).toEqual([
            {
                planned: 'A#0',
                start: at('2026-12-04T09:00Z'),
                end: at('2026-12-04T17:00Z'),
            },
            {
                planned: 'A#0',
                start: at('2026-12-07T09:00Z'),
                end: at('2026-12-07T17:00Z'),
            },
        ]);
    });
    test('a task with only a start latest limit ends its effort of availability after it', () => {
        const { state, problems } = scheduled(
            [
                entry('A', {
                    effort: 'PT8H',
                    start: { latest: [at('2026-12-09T12:00Z')] },
                }),
            ],
            weekdays,
        );
        expect(problems).toEqual([]);
        expect(state.entry('A').window.end.latest).toEqual(
            at('2026-12-10T12:00Z'),
        );
        expect(state.entry('A').scheduled).toEqual([
            {
                planned: 'A#0',
                start: at('2026-12-09T12:00Z'),
                end: at('2026-12-09T17:00Z'),
            },
            {
                planned: 'A#0',
                start: at('2026-12-10T09:00Z'),
                end: at('2026-12-10T12:00Z'),
            },
        ]);
    });

    test('start in unavailable time moves to the next available instant', () => {
        const { state } = scheduled(
            [
                entry('A', {
                    effort: 'PT1H',
                    start: { earliest: [at('2026-12-05T12:00Z')] },
                }),
            ],
            weekdays,
        );
        expect(state.entry('A').scheduled[0].start).toEqual(
            at('2026-12-07T09:00Z'),
        );
    });
    test('dependencies see the last end', () => {
        const { state } = scheduled(
            [
                entry('A', {
                    effort: 'PT16H',
                    start: { earliest: [at('2026-12-04T09:00Z')] },
                }),
                entry('B', {
                    effort: 'PT1H',
                    start: { earliest: [endOf('A')] },
                }),
            ],
            weekdays,
        );
        expect(state.entry('B').scheduled[0].start).toEqual(
            at('2026-12-08T09:00Z'),
        );
    });
    test('no-available-time terminates', () => {
        const { state, problems } = scheduled(
            [
                entry('A', {
                    effort: 'PT1H',
                    start: { earliest: [at('2026-01-01T00:00Z')] },
                }),
            ],
            TimeSet.never,
        );
        expect(problems.map((p) => p.code)).toEqual(['no-available-time']);
        expect(problems[0].ids).toEqual(['A']);
        expect(state.entry('A').scheduled).toEqual([]);
    });
    test('late against the last end', () => {
        const { problems } = scheduled(
            [
                entry('A', {
                    effort: 'PT16H',
                    start: { earliest: [at('2026-12-04T09:00Z')] },
                    end: { latest: [at('2026-12-05T00:00Z')] },
                }),
            ],
            weekdays,
        );
        expect(problems.map((p) => p.code)).toEqual(['late']);
    });
    test('effort in always-available time is exact across DST', () => {
        const state = new State({ now: NOW, timeZone: 'Europe/Berlin' });
        state.replaceAll([
            entry('A', {
                effort: 'P2D',
                start: { earliest: [at('2026-03-27T23:00Z')] },
            }),
        ]);
        schedule(state);
        expect(state.entry('A').scheduled[0].end).toEqual(
            at('2026-03-29T23:00Z'),
        );
    });
    test('a start dependency resolves to the first ScheduledSlot start', () => {
        const { state } = scheduled(
            [
                entry('A', {
                    effort: 'PT16H',
                    start: { earliest: [at('2026-12-04T09:00Z')] },
                }),
                entry('B', {
                    effort: 'PT1H',
                    start: { earliest: [startOf('A')] },
                }),
            ],
            weekdays,
        );
        expect(state.entry('A').scheduled).toHaveLength(2);
        expect(state.entry('B').scheduled[0].start).toEqual(
            at('2026-12-04T09:00Z'),
        );
    });
    test('zero effort is a problem and schedules nothing', () => {
        const { state, problems } = scheduled([
            entry('A', {
                effort: 'PT0S',
                start: { earliest: [at('2026-12-04T09:00Z')] },
            }),
        ]);
        expect(problems).toEqual([
            {
                code: 'non-positive-effort',
                message: 'A needs a positive effort',
                ids: ['A'],
            },
        ]);
        expect(state.entry('A').scheduled).toEqual([]);
    });
    test('an effort in months is a problem and schedules nothing', () => {
        const { state, problems } = scheduled([
            entry('A', {
                effort: 'P1M',
                start: { earliest: [at('2026-12-04T09:00Z')] },
            }),
        ]);
        expect(problems).toEqual([
            {
                code: 'non-exact-effort',
                message: 'A has an effort in months or years',
                ids: ['A'],
            },
        ]);
        expect(state.entry('A').scheduled).toEqual([]);
    });
});

describe('schedule offsets', () => {
    const a = () =>
        entry('A', { start: { earliest: [day('03-01')] }, effort: 'P2D' });

    test('an offset after an edge adds elapsed time', () => {
        const { state } = run([
            a(),
            entry('B', { start: { earliest: [endOf('A', 'P2D')] } }),
        ]);
        expect(span(state, 'B')[0]).toBe('2026-03-05T00:00:00Z');
    });

    test('an offset before an edge subtracts elapsed time', () => {
        const { state } = run([
            a(),
            entry('B', { start: { earliest: [endOf('A', 'P1D', 'before')] } }),
        ]);
        expect(span(state, 'B')[0]).toBe('2026-03-02T00:00:00Z');
    });

    test('a day of offset is 24 hours across the spring change', () => {
        const { state } = run(
            [
                entry('A', {
                    start: { earliest: [at('2026-03-28T10:00:00Z')] },
                    effort: 'PT1H',
                }),
                entry('B', { start: { earliest: [endOf('A', 'P1D')] } }),
            ],
            'Europe/Berlin',
        );
        expect(
            state
                .entry('B')
                .scheduled[0].start.toZonedDateTimeISO('Europe/Berlin')
                .toPlainDateTime()
                .toString(),
        ).toBe('2026-03-29T13:00:00');
    });

    describe('in a TimeSet', () => {
        const office = TimeSet.weekly(
            Object.fromEntries(
                ['mon', 'tue', 'wed', 'thu', 'fri'].map((d) => [
                    d,
                    [['09:00', '17:00']],
                ]),
            ),
            'UTC',
        );
        const inOffice = (ref, offset) => ({
            ...endOf(ref, offset),
            offsetIn: 'office',
        });
        function runWithOffice(entries) {
            const state = new State({
                now: NOW,
                timeZone: 'UTC',
                timeSets: new Map([['office', office]]),
            });
            state.replaceAll(entries);
            return { state, ...schedule(state) };
        }

        test('an offset counts only the TimeSet time', () => {
            const { state } = runWithOffice([
                entry('A', {
                    start: { earliest: [at('2026-03-06T09:00:00Z')] },
                    effort: 'PT8H',
                }),
                entry('B', { start: { earliest: [inOffice('A', 'PT8H')] } }),
            ]);
            expect(span(state, 'B')[0]).toBe('2026-03-09T17:00:00Z');
        });

        test('a dependent limits its target through the TimeSet', () => {
            const { state } = runWithOffice([
                entry('A', { end: { latest: [day('03-20')] } }),
                entry('B', {
                    start: { earliest: [inOffice('A', 'PT8H')] },
                    end: { latest: [at('2026-03-09T17:00:00Z')] },
                    effort: 'PT1H',
                }),
            ]);
            expect(endLatestOf(state, 'A')).toEqual(at('2026-03-06T16:00:00Z'));
        });

        describe('a start latest in unavailable time', () => {
            const officeState = (entries) => {
                const state = new State({
                    now: NOW,
                    timeZone: 'UTC',
                    availability: office,
                });
                state.replaceAll(entries);
                return { state, ...schedule(state) };
            };
            const task = (startLatest, kind = 'task') =>
                entry('T', {
                    kind,
                    effort: kind === 'task' ? 'PT4H' : 'PT0S',
                    start: { latest: [at(startLatest)] },
                });

            test.each(['2026-03-04T17:00:00Z', '2026-03-04T18:00:00Z'])(
                'at %s is not late for a task scheduled after the offset',
                (limit) => {
                    const { state, problems } = officeState([task(limit)]);
                    expect(span(state, 'T')).toEqual([
                        '2026-03-05T09:00:00Z',
                        '2026-03-05T13:00:00Z',
                    ]);
                    expect(problems).toEqual([]);
                },
            );

            test('a limit before available time is still late', () => {
                const { problems } = officeState([
                    entry('T', {
                        effort: 'PT4H',
                        start: {
                            earliest: [at('2026-03-05T09:00:00Z')],
                            latest: [at('2026-03-04T10:00:00Z')],
                        },
                    }),
                ]);
                expect(problems).toContainEqual(
                    expect.objectContaining({ code: 'late', ids: ['T'] }),
                );
            });

            test('a milestone keeps the calendar comparison', () => {
                const { problems } = officeState([
                    entry('M', {
                        kind: 'milestone',
                        start: {
                            earliest: [at('2026-03-05T09:00:00Z')],
                            latest: [at('2026-03-04T18:00:00Z')],
                        },
                    }),
                ]);
                expect(problems).toContainEqual(
                    expect.objectContaining({ code: 'late', ids: ['M'] }),
                );
            });
        });

        test('an unknown TimeSet is a problem and the limit is unusable', () => {
            const { state, problems } = runWithOffice([
                a(),
                entry('B', {
                    start: {
                        earliest: [{ ...endOf('A', 'PT8H'), offsetIn: 'lab' }],
                    },
                }),
            ]);
            expect(problems).toContainEqual(
                expect.objectContaining({
                    code: 'unknown-time-set',
                    ids: ['B'],
                }),
            );
            expect(state.entry('B').scheduled).toEqual([]);
        });
    });
});

describe('schedule by kind', () => {
    const weekdays = TimeSet.weekly(
        Object.fromEntries(
            ['mon', 'tue', 'wed', 'thu', 'fri'].map((d) => [
                d,
                [['09:00', '17:00']],
            ]),
        ),
        'UTC',
    );
    function scheduled(entries, availability = TimeSet.always) {
        const state = new State({ now: NOW, timeZone: 'UTC', availability });
        state.replaceAll(entries);
        return { state, ...schedule(state) };
    }

    test('a task with only a latest end ends at it', () => {
        const { state, problems } = scheduled([
            entry('C', { end: { latest: [day('12-18')] }, effort: 'PT3H' }),
        ]);
        expect(problems).toEqual([]);
        expect(state.entry('C').scheduled).toEqual([
            {
                planned: 'C#0',
                start: at('2026-12-17T21:00Z'),
                end: day('12-18'),
            },
        ]);
    });

    test('a task with only a latest end ends in the last available time before it', () => {
        const { state } = scheduled(
            [
                entry('C', {
                    end: { latest: [at('2026-12-19T12:00Z')] },
                    effort: 'PT3H',
                }),
            ],
            weekdays,
        );
        expect(state.entry('C').scheduled).toEqual([
            {
                planned: 'C#0',
                start: at('2026-12-18T14:00Z'),
                end: at('2026-12-18T17:00Z'),
            },
        ]);
    });

    test('a task with only a latest end and no available time', () => {
        const { state, problems } = scheduled(
            [entry('C', { end: { latest: [day('12-18')] }, effort: 'PT3H' })],
            TimeSet.never,
        );
        expect(problems.map((p) => p.code)).toEqual(['no-available-time']);
        expect(state.entry('C').scheduled).toEqual([]);
    });

    test('a task with an earliest start is scheduled from it even if late', () => {
        const { state, problems } = scheduled([
            entry('B', {
                start: { earliest: [day('12-10')] },
                end: { latest: [at('2026-12-10T04:00Z')] },
                effort: 'PT8H',
            }),
        ]);
        expect(state.entry('B').scheduled[0].start).toEqual(day('12-10'));
        expect(problems.map((p) => p.code)).toEqual(['late']);
    });

    test('a milestone with an earliest start sits at its earliest start', () => {
        const { state, problems } = scheduled([
            entry('A', { start: { earliest: [day('12-01')] }, effort: 'P2D' }),
            entry('M', {
                kind: 'milestone',
                start: { earliest: [endOf('A')] },
            }),
        ]);
        expect(problems).toEqual([]);
        expect(state.entry('M').scheduled).toEqual([
            { planned: 'M#0', start: day('12-03'), end: day('12-03') },
        ]);
    });

    test('a milestone with only a latest end sits at it, ignoring availability', () => {
        const { state } = scheduled(
            [
                entry('M', {
                    kind: 'milestone',
                    end: { latest: [day('12-19')] },
                }),
            ],
            weekdays,
        );
        expect(state.entry('M').scheduled).toEqual([
            { planned: 'M#0', start: day('12-19'), end: day('12-19') },
        ]);
    });

    test('start and end dependencies to a milestone are its instant', () => {
        const { state } = scheduled([
            entry('M', { kind: 'milestone', end: { latest: [day('12-18')] } }),
            entry('D', { start: { earliest: [endOf('M')] } }),
            entry('E', { start: { earliest: [startOf('M')] } }),
        ]);
        expect(state.entry('D').scheduled[0].start).toEqual(day('12-18'));
        expect(state.entry('E').scheduled[0].start).toEqual(day('12-18'));
    });

    test('a group spans its limits, ignoring availability', () => {
        const { state, problems } = scheduled(
            [
                entry('A', {
                    start: { earliest: [at('2026-12-04T09:00Z')] },
                    effort: 'PT16H',
                }),
                entry('C', {
                    start: { earliest: [endOf('A')] },
                    effort: 'PT8H',
                }),
                entry('P', {
                    kind: 'group',
                    start: { earliest: [startOf('A')] },
                    end: { latest: [endOf('C')] },
                }),
            ],
            weekdays,
        );
        expect(problems).toEqual([]);
        expect(state.entry('P').scheduled).toEqual([
            {
                planned: 'P#0',
                start: at('2026-12-04T09:00Z'),
                end: at('2026-12-08T17:00Z'),
            },
        ]);
    });

    test('a dependent of a group follows its end', () => {
        const { state } = scheduled([
            entry('A', { start: { earliest: [day('12-01')] } }),
            entry('C', { start: { earliest: [endOf('A')] }, effort: 'P2D' }),
            entry('P', {
                kind: 'group',
                start: { earliest: [startOf('A')] },
                end: { latest: [endOf('C')] },
            }),
            entry('D', { start: { earliest: [endOf('P')] } }),
        ]);
        expect(state.entry('D').scheduled[0].start).toEqual(
            scheduledEndOf(state, 'C'),
        );
    });

    test('a group ending before it starts is empty-group', () => {
        const { state, problems } = scheduled([
            entry('A', { start: { earliest: [day('12-10')] } }),
            entry('C', { start: { earliest: [day('12-01')] } }),
            entry('P', {
                kind: 'group',
                start: { earliest: [startOf('A')] },
                end: { latest: [endOf('C')] },
            }),
        ]);
        expect(problems.map((p) => [p.code, p.ids])).toEqual([
            ['empty-group', ['P']],
        ]);
        expect(state.entry('P').scheduled).toEqual([]);
    });

    test('unusable earliest start limits give missing-limit and no scheduling', () => {
        const { state, problems } = scheduled([
            entry('B', {
                start: { earliest: [endOf('X')] },
                end: { latest: [day('12-18')] },
            }),
        ]);
        expect(problems.map((p) => p.code)).toEqual([
            'unknown-ref',
            'missing-limit',
        ]);
        expect(state.entry('B').scheduled).toEqual([]);
        expect(slackOf(state, state.entry('B'))).toBe(null);
    });

    test('unusable latest end limits without an earliest start give missing-limit', () => {
        const { state, problems } = scheduled([
            entry('A', { start: { earliest: [day('12-01')] } }),
            entry('C', { end: { latest: [endOf('X'), endOf('A', 'P1M')] } }),
        ]);
        expect(problems.map((p) => [p.code, p.ids])).toEqual([
            ['unknown-ref', ['C', 'X']],
            ['non-exact-offset', ['C']],
            ['missing-limit', ['C']],
        ]);
        expect(state.entry('C').scheduled).toEqual([]);
        expect(slackOf(state, state.entry('C'))).toBe(null);
    });
});

describe('schedule validates dependencies in every limit list', () => {
    const lists = [
        ['start', 'earliest'],
        ['start', 'latest'],
        ['end', 'earliest'],
        ['end', 'latest'],
    ];
    const holding = (edge, list, limit) =>
        entry('B', {
            start: {
                earliest: [day('03-02')],
                ...(edge === 'start' && { [list]: [day('03-02'), limit] }),
            },
            ...(edge === 'end' && { end: { [list]: [limit] } }),
        });

    test.each(lists)('in %s.%s', (edge, list) => {
        const state = new State({ now: NOW, timeZone: 'UTC' });
        state.replaceAll([
            entry('A', { start: { earliest: [day('03-01')] } }),
            holding(edge, list, endOf('X')),
        ]);
        const unknownRef = schedule(state).problems;
        state.replaceAll([
            entry('A', { start: { earliest: [day('03-01')] } }),
            holding(edge, list, endOf('A', 'P1M')),
        ]);
        const nonExactOffset = schedule(state).problems;
        state.replaceAll([
            entry('A', { start: { earliest: [day('03-01')] } }),
            holding(edge, list, { ...endOf('A', 'PT1H'), offsetIn: 'lab' }),
        ]);
        const unknownTimeSet = schedule(state).problems;
        expect(
            [unknownRef, nonExactOffset, unknownTimeSet].map((problems) =>
                problems.map(({ code, ids }) => [code, ids]),
            ),
        ).toEqual([
            [['unknown-ref', ['B', 'X']]],
            [['non-exact-offset', ['B']]],
            [['unknown-time-set', ['B']]],
        ]);
    });
});

const scheduledEndOf = (state, id) => state.entry(id).scheduled.at(-1).end;

/** A group locked to two edges, as `start: { at }, end: { at }` writes it. */
const group = (id, start, end) =>
    entry(id, {
        kind: 'group',
        start: { earliest: [start], latest: [start] },
        end: { earliest: [end], latest: [end] },
    });

const weekdays = TimeSet.weekly(
    Object.fromEntries(
        ['mon', 'tue', 'wed', 'thu', 'fri'].map((d) => [
            d,
            [['09:00', '17:00']],
        ]),
    ),
    'UTC',
);

function withAvailability(entries, availability) {
    const state = new State({ now: NOW, timeZone: 'UTC', availability });
    state.replaceAll(entries);
    return { state, ...schedule(state) };
}

const afterOf = (state, id) =>
    slackOf(state, state.entry(id))?.after?.toString() ?? null;
const endLatestOf = (state, id) => state.entry(id).window?.end.latest ?? null;
const endLatestCauseOf = (state, id) => state.entry(id).window.end.latestCause;

function twoPlanned(id, plannedSpecs) {
    return {
        ...entry(id),
        planned: plannedSpecs.map(({ effort, ...limits }, i) => ({
            id: `${id}#${i}`,
            effort: Temporal.Duration.from(effort),
            ...edges(limits),
        })),
    };
}

describe('schedule windows and slack', () => {
    test('slack after runs from the scheduled end to the latest end', () => {
        const { state } = run([
            entry('A', {
                start: { earliest: [day('12-01')] },
                end: { latest: [day('12-05')] },
            }),
        ]);
        expect(endLatestOf(state, 'A')).toEqual(day('12-05'));
        expect(afterOf(state, 'A')).toBe('P3D');
        expect(slackOf(state, state.entry('A')).before.toString()).toBe('PT0S');
    });

    test('slack before runs from the earliest allowed start, dependencies resolved against scheduled edges', () => {
        const { state } = run([
            entry('C', { end: { latest: [day('12-10')] } }),
            entry('D', { start: { earliest: [endOf('C'), day('12-01')] } }),
        ]);
        expect(slackOf(state, state.entry('D')).before.toString()).toBe('PT0S');
        expect(slackOf(state, state.entry('C')).before).toBe(null);
    });

    test('lists an entry whose slack reads a moved dependent', () => {
        const a = entry('A', { start: { earliest: [day('12-01')] } });
        const b = (placement) => ({
            ...entry('B', {
                start: { earliest: [endOf('A')] },
                end: { latest: [day('12-10')] },
            }),
            placement,
        });
        const { state } = run([a, b(null)]);
        const windowBefore = state.entry('A').window;
        state.replace({
            ...state.entry('B'),
            placement: { sign: 1, duration: Temporal.Duration.from('P2D') },
        });
        const { changed } = schedule(state);
        expect(state.entry('A').window).toEqual(windowBefore);
        // B's placement gives way before A pushes B.
        expect(afterOf(state, 'A')).toBe('P7D');
        expect(changed.has('A')).toBe(true);
    });

    test('stores the limits each PlannedSlot is scheduled by', () => {
        const { state } = run([
            entry('A', { start: { earliest: [day('12-01')] } }),
            entry('B', {
                start: { earliest: [day('11-30'), endOf('A')] },
                end: { latest: [day('12-09'), endOf('A', 'P5D')] },
            }),
        ]);
        const b = state.entry('B');
        const [start, endLatest] = [b.planned[0].start, b.planned[0].end];
        expect(b.resolvedLimits).toEqual([
            {
                earliestStart: day('12-02'),
                earliestEnd: undefined,
                endLatest: day('12-07'),
                setBy: {
                    earliestStart: start.earliest[1],
                    earliestEnd: undefined,
                    endLatest: endLatest.latest[1],
                },
            },
        ]);
    });

    test('a milestone measures slack in elapsed time', () => {
        const { state } = withAvailability(
            [
                entry('M', {
                    kind: 'milestone',
                    start: { earliest: [day('12-05')] },
                    end: { latest: [day('12-07')] },
                }),
            ],
            weekdays,
        );
        expect(afterOf(state, 'M')).toBe('P2D');
    });

    test('a group has no slack', () => {
        const { state } = run([
            entry('G', {
                kind: 'group',
                start: { earliest: [day('12-01')] },
                end: { latest: [day('12-05')] },
            }),
        ]);
        expect(slackOf(state, state.entry('G'))).toBe(null);
    });

    test('slack counts available time only', () => {
        const { state } = withAvailability(
            [
                entry('A', {
                    start: { earliest: [at('2026-12-04T09:00Z')] },
                    effort: 'PT8H',
                    end: { latest: [at('2026-12-08T17:00Z')] },
                }),
            ],
            weekdays,
        );
        expect(afterOf(state, 'A')).toBe('PT16H');
    });

    test('a latest end limit of a dependent gives its target negative slack', () => {
        const { state, problems } = run([
            entry('A', { start: { earliest: [day('12-01')] } }),
            entry('B', {
                start: { earliest: [endOf('A')] },
                end: { latest: [day('12-02')] },
            }),
        ]);
        expect(afterOf(state, 'B')).toBe('-P1D');
        expect(afterOf(state, 'A')).toBe('-P1D');
        expect(endLatestOf(state, 'A')).toEqual(day('12-01'));
        expect(problems).toEqual([
            {
                code: 'late',
                message: 'B ends 1d after its limit 2026-12-02',
                ids: ['B'],
                limit: day('12-02'),
                edge: 'end',
            },
        ]);
    });

    test('an end dependency limits every PlannedSlot of its target', () => {
        const { state } = run([
            twoPlanned('X', [
                { effort: 'P1D', start: { earliest: [day('12-02')] } },
                { effort: 'P1D', start: { earliest: [day('12-01')] } },
            ]),
            entry('D', {
                start: { earliest: [endOf('X')] },
                end: { latest: [day('12-06')] },
            }),
        ]);
        // X#0: latest start 12-04, earliest 12-02; X#1: 12-04 and, after
        // X#0, 12-03
        expect(endLatestOf(state, 'X')).toEqual(day('12-05'));
        expect(afterOf(state, 'X')).toBe('P1D');
    });

    test('a start dependency limits only the first PlannedSlot', () => {
        const { state } = run([
            twoPlanned('X', [
                { effort: 'P1D', start: { earliest: [day('12-02')] } },
                { effort: 'P1D', start: { earliest: [day('12-01')] } },
            ]),
            entry('D', {
                start: { earliest: [startOf('X')] },
                end: { latest: [day('12-06')] },
            }),
        ]);
        expect(state.entry('X').window.start.latest).toEqual(day('12-05'));
        expect(endLatestOf(state, 'X')).toBe(null);
        // Moving X later pushes D toward its latest end.
        expect(afterOf(state, 'X')).toBe('P3D');
    });

    test('a start dependency with an offset limits through availability', () => {
        const { state } = withAvailability(
            [
                entry('X', {
                    start: { earliest: [at('2026-12-04T09:00Z')] },
                    effort: 'PT8H',
                }),
                entry('D', {
                    start: { earliest: [startOf('X', 'PT1H')] },
                    effort: 'PT1H',
                    end: { latest: [at('2026-12-08T11:00Z')] },
                }),
            ],
            weekdays,
        );
        // D starts by Tue 10:00, so X starts by Tue 09:00
        expect(state.entry('X').window.start.latest).toEqual(
            at('2026-12-08T09:00Z'),
        );
        // and ends by Tue 17:00, 8h of availability later
        expect(endLatestOf(state, 'X')).toEqual(at('2026-12-08T17:00Z'));
    });

    test('a latest end dependency never moves its target', () => {
        const { state, problems } = run([
            entry('X', { start: { earliest: [day('12-05')] } }),
            entry('D', {
                start: { earliest: [day('12-01')] },
                effort: 'P5D',
                end: { latest: [startOf('X')] },
            }),
        ]);
        expect(span(state, 'X')).toEqual([
            '2026-12-05T00:00:00Z',
            '2026-12-06T00:00:00Z',
        ]);
        expect(endLatestOf(state, 'X')).toBe(null);
        expect(afterOf(state, 'X')).toBe(null);
        expect(afterOf(state, 'D')).toBe('-P1D');
        expect(problems).toEqual([
            {
                code: 'late',
                message: 'D ends 1d after its limit X.start',
                ids: ['D'],
                limit: startOf('X'),
                edge: 'end',
            },
        ]);
    });

    test('late names a dependency with its offset, once per missed limit', () => {
        const { problems } = run([
            entry('A', { start: { earliest: [day('12-01')] } }),
            entry('B', {
                start: { earliest: [day('12-01')] },
                effort: 'P4D',
                end: {
                    latest: [endOf('A', 'P2D'), day('12-03'), day('12-09')],
                },
            }),
        ]);
        expect(problems.map((p) => p.message)).toEqual([
            'B ends 1d after its limit 2d after A.end',
            'B ends 2d after its limit 2026-12-03',
        ]);
    });

    test('a soft-order loop is a conflict and leaves both entries late', () => {
        const beforeB = startOf('b', 'P1D', 'before');
        const beforeA = startOf('a', 'P1D', 'before');
        const { state, problems } = run([
            entry('a', { end: { latest: [day('03-10'), beforeB] } }),
            entry('b', { end: { latest: [day('03-10'), beforeA] } }),
        ]);
        expect(problems).toEqual([
            {
                code: 'conflict',
                message:
                    'limits conflict: a.end.latest 1d before b.start, b.end.latest 1d before a.start',
                ids: ['b', 'a'],
                limits: [beforeB, beforeA],
            },
            {
                code: 'late',
                message: 'a ends 2d after its limit 1d before b.start',
                ids: ['a'],
                limit: beforeB,
                edge: 'end',
            },
            {
                code: 'late',
                message: 'b ends 2d after its limit 1d before a.start',
                ids: ['b'],
                limit: beforeA,
                edge: 'end',
            },
        ]);
        for (const id of ['a', 'b'])
            expect(span(state, id)).toEqual([
                '2026-03-09T00:00:00Z',
                '2026-03-10T00:00:00Z',
            ]);
    });

    test('an entry without an earliest start moves earlier for a dependent', () => {
        const { state, problems } = run([
            entry('C', { end: { latest: [startOf('M')] } }),
            entry('M', { kind: 'milestone', end: { latest: [day('12-18')] } }),
            entry('D', {
                start: { earliest: [endOf('C')] },
                end: { latest: [day('12-16')] },
            }),
        ]);
        expect(problems).toEqual([]);
        expect(scheduledEndOf(state, 'C')).toEqual(day('12-15'));
        expect(span(state, 'D')).toEqual([
            '2026-12-15T00:00:00Z',
            '2026-12-16T00:00:00Z',
        ]);
        expect(endLatestOf(state, 'C')).toEqual(day('12-15'));
        expect(afterOf(state, 'C')).toBe('PT0S');
        expect(afterOf(state, 'D')).toBe('PT0S');
        expect(afterOf(state, 'M')).toBe('PT0S');
    });

    describe("a group passes its dependents' limits to its end dependencies", () => {
        const entries = (dependentLatestEnd) => [
            entry('A', { start: { earliest: [day('12-01')] } }),
            entry('C', { start: { earliest: [day('12-02')] }, effort: 'P2D' }),
            group('P', startOf('A'), endOf('C')),
            entry('D', {
                start: { earliest: [endOf('P')] },
                end: { latest: [dependentLatestEnd] },
            }),
        ];

        test('tight', () => {
            const { state } = run(entries(day('12-05')));
            expect(endLatestOf(state, 'C')).toEqual(day('12-04'));
            expect(afterOf(state, 'C')).toBe('PT0S');
            expect(endLatestOf(state, 'P')).toEqual(day('12-04'));
            expect(afterOf(state, 'P')).toBe(null);
            // The group's start pulls A's start, and A's end with it.
            expect(endLatestOf(state, 'A')).toEqual(day('12-05'));
            // A pushes only the group's start, which has no latest limit
            // but A's start.
            expect(afterOf(state, 'A')).toBe(null);
        });

        test('with slack', () => {
            const { state } = run(entries(day('12-10')));
            expect(endLatestOf(state, 'C')).toEqual(day('12-09'));
            expect(afterOf(state, 'C')).toBe('P5D');
        });
    });

    test('a group passes its fixed latest end to its end.latest dependencies', () => {
        const { state } = run([
            entry('C', { start: { earliest: [day('12-02')] }, effort: 'P2D' }),
            entry('P', {
                kind: 'group',
                start: { earliest: [day('12-01')] },
                end: {
                    earliest: [endOf('C')],
                    latest: [endOf('C'), day('12-03')],
                },
            }),
        ]);
        expect(endLatestOf(state, 'C')).toEqual(day('12-03'));
        expect(afterOf(state, 'C')).toBe('-P1D');
    });

    test('a group follows its child as scheduled last', () => {
        const { state } = run([
            entry('C', { end: { latest: [day('12-10')] } }),
            entry('P', {
                kind: 'group',
                start: { earliest: [day('12-01')] },
                end: { earliest: [endOf('C')], latest: [endOf('C')] },
            }),
            entry('D', {
                start: { earliest: [endOf('P')] },
                end: { latest: [day('12-06')] },
            }),
        ]);
        expect(scheduledEndOf(state, 'C')).toEqual(day('12-05'));
        expect(span(state, 'P')).toEqual([
            '2026-12-01T00:00:00Z',
            '2026-12-05T00:00:00Z',
        ]);
        expect(span(state, 'D')[0]).toBe('2026-12-05T00:00:00Z');
    });

    test('the spec example end to end', () => {
        const { state, problems } = run([
            entry('A', {
                start: { earliest: [day('12-07')] },
                effort: 'PT14H',
            }),
            entry('B', {
                effort: 'PT8H',
                start: { earliest: [endOf('A'), day('12-08')] },
                end: { latest: [startOf('M', 'P1D', 'before')] },
            }),
            entry('C', { effort: 'PT3H', end: { latest: [startOf('M')] } }),
            entry('M', { kind: 'milestone', end: { latest: [day('12-18')] } }),
            group('P', startOf('A'), endOf('C')),
        ]);
        expect(problems).toEqual([]);
        const result = (id) => [
            ...span(state, id),
            endLatestOf(state, id).toString(),
            afterOf(state, id),
        ];
        expect(result('A')).toEqual([
            '2026-12-07T00:00:00Z',
            '2026-12-07T14:00:00Z',
            '2026-12-16T16:00:00Z',
            // B's 10h after A give way first.
            'P9DT2H',
        ]);
        expect(result('B')).toEqual([
            '2026-12-08T00:00:00Z',
            '2026-12-08T08:00:00Z',
            '2026-12-17T00:00:00Z',
            'P8DT16H',
        ]);
        expect(result('C')).toEqual([
            '2026-12-17T21:00:00Z',
            '2026-12-18T00:00:00Z',
            '2026-12-18T00:00:00Z',
            'PT0S',
        ]);
        expect(result('M')).toEqual([
            '2026-12-18T00:00:00Z',
            '2026-12-18T00:00:00Z',
            '2026-12-18T00:00:00Z',
            'PT0S',
        ]);
        expect(result('P')).toEqual([
            '2026-12-07T00:00:00Z',
            '2026-12-18T00:00:00Z',
            '2026-12-18T00:00:00Z',
            null,
        ]);
    });

    test('cycle members have no latest end and slack only from own limits', () => {
        const { state } = run([
            entry('A', {
                start: { earliest: [day('03-01'), endOf('B')] },
                end: { latest: [day('03-10')] },
            }),
            entry('B', {
                start: { earliest: [endOf('A')] },
                end: { latest: [day('03-10')] },
            }),
        ]);
        for (const id of ['A', 'B']) expect(endLatestOf(state, id)).toBe(null);
        expect(afterOf(state, 'A')).toBe('P8D');
        expect(state.entry('B').scheduled).toEqual([]);
        expect(afterOf(state, 'B')).toBe(null);
    });

    test('a changed latest end limit of a dependent lists the anchored entry', () => {
        const a = entry('A', { start: { earliest: [day('12-01')] } });
        const b = entry('B', {
            start: { earliest: [endOf('A')] },
            end: { latest: [day('12-10')] },
        });
        const state = new State({ now: NOW });
        state.replaceAll([a, b]);
        schedule(state);
        b.planned[0].end.latest = [day('12-08')];
        const { changed } = schedule(state);
        expect([...changed].sort()).toEqual(['A', 'B']);
        expect(afterOf(state, 'A')).toBe('P5D');
    });

    test('an offset in months is a problem and the limit is unusable', () => {
        const { state, problems } = run([
            entry('A', { start: { earliest: [day('12-01')] } }),
            entry('B', {
                start: { earliest: [day('12-03'), endOf('A', 'P1M')] },
                end: { latest: [day('12-10')] },
            }),
        ]);
        expect(problems).toEqual([
            {
                code: 'non-exact-offset',
                message: 'B has an offset in months or years to A',
                ids: ['B'],
            },
        ]);
        expect(span(state, 'B')[0]).toBe('2026-12-03T00:00:00Z');
        expect(afterOf(state, 'A')).toBe(null);
    });

    test('each problem is reported once', () => {
        const { problems } = run([
            entry('A', { start: { earliest: [day('03-01'), endOf('B')] } }),
            entry('B', { start: { earliest: [day('03-01'), endOf('A')] } }),
            entry('C', {
                start: { earliest: [endOf('X')] },
                end: { latest: [day('03-01')] },
            }),
            entry('D', {
                start: { earliest: [day('03-01')] },
                effort: 'P2D',
                end: { latest: [day('03-02')] },
            }),
        ]);
        expect(problems.map((p) => p.code).sort()).toEqual([
            'cycle',
            'late',
            'missing-limit',
            'unknown-ref',
        ]);
    });

    describe('PlannedSlots of one entry', () => {
        test('an entry without an earliest start schedules its PlannedSlots back to back', () => {
            const { state } = run([
                twoPlanned('X', [
                    { effort: 'P1D', end: { latest: [day('03-10')] } },
                    { effort: 'P1D', end: { latest: [day('03-10')] } },
                ]),
            ]);
            expect(
                state
                    .entry('X')
                    .scheduled.map((s) => [s.start, s.end].map(String)),
            ).toEqual([
                [day('03-08').toString(), day('03-09').toString()],
                [day('03-09').toString(), day('03-10').toString()],
            ]);
        });

        const scheduledSpans = (state, id) =>
            state.entry(id).scheduled.map((s) => [s.start, s.end].map(String));

        test('an earliest end only on the last PlannedSlot schedules them back to back before it', () => {
            const { state, problems } = run([
                twoPlanned('a', [
                    { effort: 'P1D', end: { latest: [day('12-20')] } },
                    { effort: 'P1D', end: { earliest: [day('12-10')] } },
                ]),
            ]);
            expect(problems).toEqual([]);
            expect(scheduledSpans(state, 'a')).toEqual([
                [day('12-08').toString(), day('12-09').toString()],
                [day('12-09').toString(), day('12-10').toString()],
            ]);
        });

        test('three PlannedSlots end at the last earliest end, each in availability', () => {
            const { state, problems } = withAvailability(
                [
                    twoPlanned('a', [
                        { effort: 'PT4H' },
                        { effort: 'PT8H' },
                        {
                            effort: 'PT2H',
                            end: { earliest: [at('2026-12-08T11:00Z')] },
                        },
                    ]),
                ],
                weekdays,
            );
            expect(problems).toEqual([]);
            // Tue 09:00-11:00, Mon 09:00-17:00, Fri 13:00-17:00
            expect(scheduledSpans(state, 'a')).toEqual(
                [
                    ['2026-12-04T13:00Z', '2026-12-04T17:00Z'],
                    ['2026-12-07T09:00Z', '2026-12-07T17:00Z'],
                    ['2026-12-08T09:00Z', '2026-12-08T11:00Z'],
                ].map((pair) => pair.map((iso) => at(iso).toString())),
            );
        });

        test('an entry with an earliest start starts a PlannedSlot after the previous one', () => {
            const { state } = run([
                twoPlanned('X', [
                    { effort: 'P2D', start: { earliest: [day('03-01')] } },
                    { effort: 'P1D', start: { earliest: [day('03-02')] } },
                ]),
            ]);
            expect(
                state
                    .entry('X')
                    .scheduled.map((s) => [s.start, s.end].map(String)),
            ).toEqual([
                [day('03-01').toString(), day('03-03').toString()],
                [day('03-03').toString(), day('03-04').toString()],
            ]);
        });
    });
});

describe('schedule and now', () => {
    const now = day('03-05');

    function runAt(entries, availability = TimeSet.always) {
        const state = new State({ now, timeZone: 'UTC', availability });
        state.replaceAll(entries);
        return { state, ...schedule(state) };
    }

    const withProgress = (progress, scheduled) => ({ ...scheduled, progress });
    const slots = (state, id) =>
        state.entry(id).scheduled.map((s) => [s.start, s.end].map(String));
    const days = (...pairs) =>
        pairs.map((pair) => pair.map((md) => day(md).toString()));
    const overdueOf = (state, id) =>
        overdueEffortOf(state, state.entry(id))?.toString() ?? null;

    describe('a task whose earliest start has passed stays there', () => {
        const task = (progress) =>
            withProgress(
                progress,
                entry('A', {
                    start: { earliest: [day('03-02')] },
                    effort: 'P2D',
                }),
            );

        test('not started: all its effort is overdue', () => {
            const { state, problems } = runAt([task(0)]);
            expect(slots(state, 'A')).toEqual(days(['03-02', '03-04']));
            expect(overdueOf(state, 'A')).toBe('P2D');
            expect(problems).toEqual([
                {
                    code: 'overdue-effort',
                    message: 'A has 2d of remaining effort before now',
                    ids: ['A'],
                },
            ]);
        });

        test('half done: the remaining effort is overdue', () => {
            const { state } = runAt([task(50)]);
            expect(slots(state, 'A')).toEqual(days(['03-02', '03-04']));
            expect(overdueOf(state, 'A')).toBe('P1D');
        });

        test('done: nothing is overdue', () => {
            const { state, problems } = runAt([task(100)]);
            expect(overdueOf(state, 'A')).toBe(null);
            expect(problems).toEqual([]);
        });
    });

    test('remaining effort directly follows the done part', () => {
        const { state } = runAt([
            withProgress(
                50,
                entry('A', {
                    start: { earliest: [day('03-01')] },
                    effort: 'P4D',
                }),
            ),
        ]);
        expect(slots(state, 'A')).toEqual(days(['03-01', '03-05']));
        expect(overdueOf(state, 'A')).toBe('P2D');
    });

    test('remaining effort after now is not overdue', () => {
        const { state } = runAt([
            withProgress(
                50,
                entry('A', {
                    start: { earliest: [day('03-04')] },
                    effort: 'P4D',
                }),
            ),
        ]);
        expect(overdueOf(state, 'A')).toBe(null);
    });

    test('overdue effort counts available time only', () => {
        const { state } = runAt(
            [
                entry('A', {
                    start: { earliest: [at('2026-03-04T09:00Z')] },
                    effort: 'PT16H',
                }),
            ],
            weekdays,
        );
        // Wed 09:00 to 17:00 lies before now (Thu 00:00), Thu's 8h after it
        expect(overdueOf(state, 'A')).toBe('PT8H');
    });

    test('a task scheduled as late as possible keeps its done part before its remaining effort', () => {
        const { state, problems } = runAt([
            withProgress(
                50,
                entry('A', { effort: 'P4D', end: { latest: [day('03-06')] } }),
            ),
        ]);
        expect(slots(state, 'A')).toEqual(days(['03-02', '03-06']));
        expect(overdueOf(state, 'A')).toBe('P1D');
        expect(problems.map((p) => p.message)).toEqual([
            'A has 1d of remaining effort before now',
        ]);
    });

    test('a task scheduled as late as possible ends at its latest end', () => {
        const { state, problems } = runAt([
            withProgress(
                50,
                entry('A', { effort: 'P4D', end: { latest: [day('03-10')] } }),
            ),
        ]);
        expect(slots(state, 'A')).toEqual(days(['03-06', '03-10']));
        expect(afterOf(state, 'A')).toBe('PT0S');
        expect(problems).toEqual([]);
    });

    test('slack ignores now', () => {
        const { state } = runAt([
            withProgress(
                50,
                entry('A', {
                    start: { earliest: [day('03-01')] },
                    effort: 'P4D',
                    end: { latest: [day('03-10')] },
                }),
            ),
        ]);
        expect(afterOf(state, 'A')).toBe('P5D');
    });

    test('a fully done task keeps its slack', () => {
        const { state, problems } = runAt([
            withProgress(
                100,
                entry('A', {
                    start: { earliest: [day('03-01')] },
                    effort: 'P2D',
                    end: { latest: [day('03-04')] },
                }),
            ),
        ]);
        expect(slots(state, 'A')).toEqual(days(['03-01', '03-03']));
        expect(afterOf(state, 'A')).toBe('P1D');
        expect(problems).toEqual([]);
    });

    test('milestones and groups have no overdue effort', () => {
        const { state, problems } = runAt([
            entry('M', {
                kind: 'milestone',
                start: { earliest: [day('03-01')] },
            }),
            entry('G', {
                kind: 'group',
                start: { earliest: [day('03-01')] },
                end: { latest: [day('03-03')] },
            }),
        ]);
        expect(slots(state, 'M')).toEqual(days(['03-01', '03-01']));
        expect(slots(state, 'G')).toEqual(days(['03-01', '03-03']));
        expect(overdueOf(state, 'M')).toBe(null);
        expect(overdueOf(state, 'G')).toBe(null);
        expect(problems).toEqual([]);
    });

    test('another now changes nothing scheduled', () => {
        const { state } = runAt([
            entry('A', { start: { earliest: [day('03-02')] }, effort: 'P2D' }),
        ]);
        const { changed } = schedule(state, day('03-01'));
        expect(changed.size).toBe(0);
        expect(slots(state, 'A')).toEqual(days(['03-02', '03-04']));
    });

    describe('PlannedSlots of one entry', () => {
        test('as late as possible, they end one after another by the latest end', () => {
            const { state, problems } = runAt([
                twoPlanned('X', [
                    { effort: 'P1D', end: { latest: [day('03-06')] } },
                    { effort: 'P1D', end: { latest: [day('03-06')] } },
                ]),
            ]);
            expect(slots(state, 'X')).toEqual(
                days(['03-04', '03-05'], ['03-05', '03-06']),
            );
            expect(problems.map((p) => p.message)).toEqual([
                'X has 1d of remaining effort before now',
            ]);
        });

        test('done effort is consumed in PlannedSlot order', () => {
            const { state } = runAt([
                withProgress(
                    50,
                    twoPlanned('X', [
                        { effort: 'P2D', start: { earliest: [day('03-01')] } },
                        { effort: 'P2D', start: { earliest: [day('03-01')] } },
                    ]),
                ),
            ]);
            expect(slots(state, 'X')).toEqual(
                days(['03-01', '03-03'], ['03-03', '03-05']),
            );
            expect(overdueOf(state, 'X')).toBe('P2D');
        });

        test('a PlannedSlot that schedules nothing keeps the sequence with an earliest start', () => {
            const { state } = runAt([
                twoPlanned('X', [
                    { effort: 'P1D', start: { earliest: [day('03-06')] } },
                    { effort: 'PT0S', start: { earliest: [day('03-01')] } },
                    { effort: 'P1D', start: { earliest: [day('03-01')] } },
                ]),
            ]);
            expect(slots(state, 'X')).toEqual(
                days(['03-06', '03-07'], ['03-07', '03-08']),
            );
        });

        test('a PlannedSlot that schedules nothing keeps the sequence without an earliest start', () => {
            const { state } = runAt([
                twoPlanned('X', [
                    { effort: 'P1D', end: { latest: [day('03-20')] } },
                    { effort: 'PT0S', end: { latest: [day('03-20')] } },
                    { effort: 'P1D', end: { latest: [day('03-20')] } },
                ]),
            ]);
            expect(slots(state, 'X')).toEqual(
                days(['03-18', '03-19'], ['03-19', '03-20']),
            );
        });

        test('the first PlannedSlot decides the direction for all', () => {
            const { state } = runAt([
                twoPlanned('X', [
                    { effort: 'P1D', start: { earliest: [day('03-06')] } },
                    { effort: 'P1D', end: { latest: [day('03-20')] } },
                ]),
            ]);
            expect(slots(state, 'X')).toEqual(
                days(['03-06', '03-07'], ['03-07', '03-08']),
            );
        });

        test('slack counts from the last PlannedSlot end', () => {
            const { state } = runAt([
                twoPlanned('X', [
                    { effort: 'P1D', start: { earliest: [day('03-06')] } },
                    {
                        effort: 'P1D',
                        start: { earliest: [day('03-01')] },
                        end: { latest: [day('03-10')] },
                    },
                ]),
            ]);
            expect(afterOf(state, 'X')).toBe('P2D');
        });

        test('a PlannedSlot ends by the next one latest start', () => {
            const { state } = runAt([
                entry('A', { start: { earliest: [day('03-01')] } }),
                twoPlanned('X', [
                    { effort: 'P1D', start: { earliest: [endOf('A')] } },
                    {
                        effort: 'P1D',
                        start: { earliest: [day('03-01')] },
                        end: { latest: [day('03-10')] },
                    },
                ]),
            ]);
            // X#1 starts by 03-09, so X#0 by 03-08 and A ends by 03-08
            expect(endLatestOf(state, 'A')).toEqual(day('03-08'));
            expect(afterOf(state, 'A')).toBe('P6D');
        });
    });
});

describe('window causes', () => {
    const chainWithEndLatest = (endLatestOfB) => [
        entry('A', {
            start: { earliest: [day('03-01')] },
            effort: 'P1D',
            end: { latest: [day('03-10')] },
        }),
        entry('B', {
            start: { earliest: [endOf('A')] },
            effort: 'P3D',
            end: { latest: [day(endLatestOfB)] },
        }),
    ];

    test('an own latest end limit wins a tie over a dependent', () => {
        const { state } = run(chainWithEndLatest('03-13'));
        expect(endLatestOf(state, 'A')).toEqual(day('03-10'));
        expect(endLatestCauseOf(state, 'A')).toEqual({ limit: day('03-10') });
    });

    test('a dependent sets it when its limit is earlier', () => {
        const { state } = run(chainWithEndLatest('03-12'));
        expect(endLatestOf(state, 'A')).toEqual(day('03-09'));
        expect(endLatestCauseOf(state, 'A')).toEqual({
            id: 'B',
            edge: 'start',
        });
    });

    test('a group passing a limit on is the cause', () => {
        const { state } = run([
            entry('A', { start: { earliest: [day('03-01')] }, effort: 'P1D' }),
            group('G', startOf('A'), endOf('A')),
            entry('C', {
                start: { earliest: [endOf('G')] },
                effort: 'P1D',
                end: { latest: [day('03-05')] },
            }),
        ]);
        expect(endLatestOf(state, 'A')).toEqual(day('03-04'));
        expect(endLatestCauseOf(state, 'A')).toEqual({ id: 'G', edge: 'end' });
    });

    test('an own end.latest dependency is named by its limit', () => {
        const limit = startOf('C', 'P1D');
        const { state } = run([
            entry('C', {
                start: { earliest: [day('03-10')] },
                effort: 'P1D',
                end: { latest: [day('03-11')] },
            }),
            entry('A', {
                start: { earliest: [day('03-01')] },
                effort: 'P1D',
                end: { latest: [day('03-20'), limit] },
            }),
        ]);
        expect(endLatestOf(state, 'A')).toEqual(day('03-11'));
        expect(endLatestCauseOf(state, 'A').limit).toBe(limit);
    });

    test('is null without a latest end', () => {
        const { state } = run([
            entry('A', { start: { earliest: [day('03-01')] }, effort: 'P1D' }),
        ]);
        expect(endLatestOf(state, 'A')).toBe(null);
        expect(endLatestCauseOf(state, 'A')).toBe(null);
    });
});

describe('dependencies in latest lists', () => {
    // A ends before B starts, B starts after A ends.
    const pair = (bEarliest = []) => [
        entry('A', {
            end: { latest: [startOf('B', 'PT0S', 'before')] },
            effort: 'P2D',
        }),
        entry('B', {
            start: { earliest: [endOf('A'), ...bEarliest] },
            end: { latest: [day('03-10')] },
        }),
    ];

    test('neither order nor form a cycle', () => {
        const { state, problems } = run(pair());
        expect(problems).toEqual([]);
        expect(span(state, 'A')).toEqual([
            '2026-03-07T00:00:00Z',
            '2026-03-09T00:00:00Z',
        ]);
        expect(span(state, 'B')).toEqual([
            '2026-03-09T00:00:00Z',
            '2026-03-10T00:00:00Z',
        ]);
        expect(state.entry('A').window).not.toBe(null);
    });

    test('are checked for late against the final scheduled edges', () => {
        const [a, b] = pair();
        a.planned[0].start.earliest = [day('03-08')];
        a.planned[0].end.latest = [startOf('B', 'P1D', 'before')];
        const { problems } = run([a, b]);
        expect(problems.map(({ message }) => message)).toEqual([
            'A ends 1d after its limit 1d before B.start',
            'B ends 1d after its limit 2026-03-10',
        ]);
    });

    describe('the plan data example', () => {
        const plan = (launchOffset) => [
            entry('design', { start: { earliest: [day('12-01')] } }),
            entry('content', {
                effort: 'P2D',
                start: { earliest: [endOf('design', 'P1D')] },
                end: {
                    latest: [startOf('launch', 'P1D', 'before'), day('12-17')],
                },
            }),
            entry('launch', {
                kind: 'milestone',
                start: { earliest: [endOf('content', launchOffset)] },
            }),
        ];

        test('schedules content and launch without a cycle', () => {
            const { state, problems } = run(plan('P1D'));
            expect(problems).toEqual([]);
            expect(span(state, 'content')).toEqual([
                '2026-12-03T00:00:00Z',
                '2026-12-05T00:00:00Z',
            ]);
            expect(span(state, 'launch')[0]).toBe('2026-12-06T00:00:00Z');
        });

        test('reports content late when launch follows it directly', () => {
            const { problems } = run(plan('PT0S'));
            expect(problems.map(({ message }) => message)).toEqual([
                'content ends 1d after its limit 1d before launch.start',
            ]);
        });
    });

    test('wait for their dependency entry where earliest dependencies allow', () => {
        const { state, problems } = run([
            entry('A', { end: { latest: [startOf('B')] } }),
            entry('B', {
                start: { earliest: [day('03-01')] },
                end: { latest: [day('03-10')] },
            }),
        ]);
        expect(problems).toEqual([]);
        expect(span(state, 'A')[1]).toBe('2026-03-01T00:00:00Z');
    });
});

describe('an earliest end limit', () => {
    test('raises the start so the end holds', () => {
        const { state, problems } = run([
            entry('A', {
                start: { earliest: [day('03-01')] },
                end: { earliest: [day('03-05')] },
            }),
        ]);
        expect(problems).toEqual([]);
        expect(span(state, 'A')).toEqual([
            '2026-03-04T00:00:00Z',
            '2026-03-05T00:00:00Z',
        ]);
        expect(state.entry('A').window.start.earliest).toEqual(day('03-04'));
    });

    test('alone schedules a task as early as possible', () => {
        const { state } = run([
            entry('A', { end: { earliest: [day('03-05')] }, effort: 'P2D' }),
        ]);
        expect(span(state, 'A')).toEqual([
            '2026-03-03T00:00:00Z',
            '2026-03-05T00:00:00Z',
        ]);
    });

    test('holds through availability', () => {
        const { state } = withAvailability(
            [
                entry('A', {
                    effort: 'PT8H',
                    end: { earliest: [at('2026-12-07T13:00Z')] },
                }),
            ],
            weekdays,
        );
        // Mon 13:00 minus 8h of office time: Fri 13:00
        const { scheduled } = state.entry('A');
        expect(scheduled[0].start).toEqual(at('2026-12-04T13:00Z'));
        expect(scheduled.at(-1).end).toEqual(at('2026-12-07T13:00Z'));
    });
});

describe('a group end', () => {
    test('does not end before its earliest end and is late against its latest', () => {
        const { state, problems } = run([
            entry('C', { start: { earliest: [day('12-02')] }, effort: 'P2D' }),
            entry('P', {
                kind: 'group',
                start: { earliest: [day('12-01')] },
                end: {
                    earliest: [endOf('C')],
                    latest: [endOf('C'), day('12-03')],
                },
            }),
        ]);
        expect(span(state, 'P')).toEqual([
            '2026-12-01T00:00:00Z',
            '2026-12-04T00:00:00Z',
        ]);
        expect(problems.map(({ message }) => message)).toEqual([
            'P ends 1d after its limit 2026-12-03',
        ]);
    });
});

describe('problems are reported once', () => {
    test('an unusable dependency in a lock', () => {
        const lock = endOf('X');
        const { problems } = run([
            entry('A', {
                start: { earliest: [day('03-01'), lock], latest: [lock] },
            }),
        ]);
        expect(problems.map(({ code }) => code)).toEqual(['unknown-ref']);
    });

    test('a missed dropped conflict dependency is late once', () => {
        const { problems } = run([
            entry('A', { start: { earliest: [day('03-02')] }, effort: 'P2D' }),
            entry('D', {
                start: { earliest: [endOf('A')] },
                end: { latest: [endOf('A', 'P2D')] },
                effort: 'P3D',
            }),
        ]);
        expect(problems.filter(({ code }) => code === 'late')).toHaveLength(1);
    });

    test('an entry without PlannedSlots is skipped', () => {
        const empty = { ...entry('E'), planned: [] };
        const { state } = run([empty]);
        expect(state.entry('E').scheduled).toEqual([]);
    });

    test('overdue effort is named in whole minutes', () => {
        const state = new State({ now: at('2026-03-02T00:00:30.5Z') });
        state.replaceAll([
            entry('A', { start: { earliest: [day('03-01')] }, effort: 'P2D' }),
        ]);
        expect(schedule(state).problems.map(({ message }) => message)).toEqual([
            'A has 1d of remaining effort before now',
        ]);
    });
});

describe('missedLatestOf', () => {
    const missed = (entries, id) => {
        const { state } = run(entries);
        return missedLatestOf(state, state.entry(id));
    };
    const draft = () =>
        entry('A', { start: { earliest: [day('03-02')] }, effort: 'P2D' });

    test('is the dropped conflict dependency the scheduled end exceeds', () => {
        const limit = endOf('A', 'P2D');
        const result = missed(
            [
                draft(),
                entry('D', {
                    start: { earliest: [endOf('A')] },
                    end: { latest: [limit] },
                    effort: 'P3D',
                }),
            ],
            'D',
        );
        expect(result.limit).toBe(limit);
        expect(result.instant).toEqual(day('03-06'));
    });

    test('is the earliest of several missed limits', () => {
        const result = missed(
            [
                entry('B', {
                    start: { earliest: [day('03-02')] },
                    end: { latest: [day('03-03'), day('03-04')] },
                    effort: 'P5D',
                }),
            ],
            'B',
        );
        expect(result.instant).toEqual(day('03-03'));
    });

    test('is null when every latest limit holds', () => {
        expect(
            missed(
                [
                    entry('B', {
                        start: { earliest: [day('03-02')] },
                        end: { latest: [day('03-10')] },
                    }),
                ],
                'B',
            ),
        ).toBe(null);
    });
});

describe('a conflict between limits', () => {
    const draft = () =>
        entry('A', { start: { earliest: [day('03-02')] }, effort: 'P2D' });
    const translateLimit = endOf('A', 'P2D');
    const translate = () =>
        entry('D', {
            start: { earliest: [endOf('A')] },
            end: { latest: [translateLimit] },
            effort: 'P3D',
        });

    test('leaves the dependency entry as without it and makes the holder late', () => {
        const alone = run([draft()]).state.entry('A');
        const { state, problems } = run([draft(), translate()]);
        expect(state.entry('A').scheduled).toEqual(alone.scheduled);
        expect(state.entry('A').window).toEqual(alone.window);
        expect(problems.map(({ code, message }) => [code, message])).toEqual([
            [
                'conflict',
                'limits conflict: D.end.latest 2d after A.end, D.start.earliest A.end',
            ],
            ['late', 'D ends 1d after its limit 2d after A.end'],
        ]);
    });

    test('an end.latest dependency to an entry the target pushes does not limit it', () => {
        const { state } = run([
            draft(),
            entry('B', { start: { earliest: [endOf('A')] }, effort: 'P1D' }),
            entry('D', {
                start: { earliest: [endOf('A')] },
                end: { latest: [endOf('B', 'P1D')] },
                effort: 'P3D',
            }),
        ]);
        expect(endLatestOf(state, 'A')).toBeNull();
    });

    test('through a chain, it limits none of the chain', () => {
        const { state, problems } = run([
            draft(),
            entry('C', { start: { earliest: [endOf('A')] }, effort: 'P1D' }),
            entry('D', {
                start: { earliest: [endOf('C')] },
                end: { latest: [translateLimit] },
                effort: 'P3D',
            }),
        ]);
        expect(problems.map(({ code }) => code)).toEqual(['conflict', 'late']);
        expect(endLatestOf(state, 'C')).toBeNull();
        expect(endLatestOf(state, 'A')).toBeNull();
    });

    test('a fixed latest end still limits the target through the dependent', () => {
        const { state } = run([
            draft(),
            entry('D', {
                start: { earliest: [endOf('A')] },
                end: { latest: [day('03-06')] },
                effort: 'P3D',
            }),
        ]);
        expect(endLatestOf(state, 'A')).toEqual(day('03-03'));
        expect(endLatestCauseOf(state, 'A')).toEqual({
            id: 'D',
            edge: 'start',
        });
    });
});

describe('placement', () => {
    const allDayWeekdays = TimeSet.weekly(
        Object.fromEntries(
            ['mon', 'tue', 'wed', 'thu', 'fri'].map((d) => [
                d,
                [['00:00', '24:00']],
            ]),
        ),
        'UTC',
    );
    const placement = (sign, duration) => ({
        sign,
        duration: Temporal.Duration.from(duration),
    });
    const placed = (entrySpec, value) => ({ ...entrySpec, placement: value });
    function run(entries) {
        const state = new State({
            now: NOW,
            timeZone: 'UTC',
            availability: allDayWeekdays,
        });
        state.replaceAll(entries);
        return { state, ...schedule(state) };
    }
    const startOfB = (state) => state.entry('B').scheduled[0].start;
    const spanOfB = (state) => {
        const [{ start, end }] = state.entry('B').scheduled;
        return [start, end];
    };
    // A ends at `end` (00:00, a weekday).
    const chain = (end, bPlacement = placement(1, 'P2D')) => [
        entry('A', { end: { latest: [end] } }),
        placed(entry('B', { start: { earliest: [endOf('A')] } }), bPlacement),
    ];

    test('+2d starts two days of available time after the earliest allowed start', () => {
        const { state, problems } = run(chain(day('12-07')));
        expect(problems).toEqual([]);
        expect(startOfB(state)).toEqual(day('12-09'));
    });

    test('+2d skips the weekend', () => {
        const { state } = run(chain(day('12-04')));
        expect(startOfB(state)).toEqual(day('12-08'));
    });

    test('moves with its dependency', () => {
        const { state } = run(chain(day('12-14')));
        expect(startOfB(state)).toEqual(day('12-16'));
    });

    test('gives way rather than make the bar late', () => {
        const { state, problems } = run([
            entry('A', { end: { latest: [day('12-07')] } }),
            placed(
                entry('B', {
                    start: { earliest: [endOf('A')] },
                    end: { latest: [day('12-08')] },
                }),
                placement(1, 'P3D'),
            ),
        ]);
        expect(problems).toEqual([]);
        expect(spanOfB(state)).toEqual([day('12-07'), day('12-08')]);
    });

    test('-1d ends one day of available time before the latest end', () => {
        const { state, problems } = run([
            placed(
                entry('B', { end: { latest: [day('12-14')] } }),
                placement(-1, 'P1D'),
            ),
        ]);
        expect(problems).toEqual([]);
        // Sat and Sun have no available time.
        expect(spanOfB(state)).toEqual([day('12-10'), day('12-11')]);
    });

    test('-1d on an entry scheduled from its start ends before its latest end', () => {
        const { state, problems } = run([
            placed(
                entry('B', {
                    start: { earliest: [day('12-07')] },
                    end: { latest: [day('12-11')] },
                }),
                placement(-1, 'P1D'),
            ),
        ]);
        expect(problems).toEqual([]);
        expect(startOfB(state)).toEqual(day('12-09'));
    });

    test('-1d does not start before the earliest allowed start', () => {
        const { state } = run([
            placed(
                entry('B', {
                    start: { earliest: [day('12-07')] },
                    end: { latest: [day('12-08')] },
                }),
                placement(-1, 'P1D'),
            ),
        ]);
        expect(startOfB(state)).toEqual(day('12-07'));
    });

    test('-2d on a milestone counts elapsed time', () => {
        const { state } = run([
            placed(
                entry('M', {
                    kind: 'milestone',
                    end: { latest: [day('12-07')] },
                }),
                placement(-1, 'P2D'),
            ),
        ]);
        expect(state.entry('M').scheduled[0].start).toEqual(day('12-05'));
    });

    test('+1d with only an earliest end counts from the start that meets it', () => {
        const { state, problems } = run([
            placed(
                entry('B', { end: { earliest: [day('12-09')] } }),
                placement(1, 'P1D'),
            ),
        ]);
        expect(problems).toEqual([]);
        expect(spanOfB(state)).toEqual([day('12-09'), day('12-10')]);
    });

    test('a milestone counts elapsed time', () => {
        const { state } = run([
            placed(
                entry('M', {
                    kind: 'milestone',
                    start: { earliest: [day('12-04')] },
                }),
                placement(1, 'P2D'),
            ),
        ]);
        expect(state.entry('M').scheduled[0].start).toEqual(day('12-06'));
    });

    test('-1d without a latest end is unusable', () => {
        const { state, problems } = run(
            chain(day('12-07'), placement(-1, 'P1D')),
        );
        expect(problems).toEqual([
            {
                code: 'unusable-placement',
                message: 'B has a placement but no latest end',
                ids: ['B'],
            },
        ]);
        expect(startOfB(state)).toEqual(day('12-07'));
    });

    test('+1d without an earliest start is unusable', () => {
        const { state, problems } = run([
            placed(
                entry('B', { end: { latest: [day('12-11')] } }),
                placement(1, 'P1D'),
            ),
        ]);
        expect(problems).toEqual([
            {
                code: 'unusable-placement',
                message: 'B has a placement but no earliest start',
                ids: ['B'],
            },
        ]);
        expect(startOfB(state)).toEqual(day('12-10'));
    });
});

describe('problem identity', () => {
    test('a late problem carries the missed limit and its edge', () => {
        const limit = day('03-03');
        const { problems } = run([
            entry('B', {
                start: { earliest: [day('03-02')], latest: [day('03-01')] },
                end: { latest: [limit] },
                effort: 'P2D',
            }),
        ]);
        expect(problems).toMatchObject([
            { code: 'late', edge: 'start', limit: day('03-01') },
            { code: 'late', edge: 'end', limit },
        ]);
    });

    test('a conflict carries its limits', () => {
        const latest = endOf('A', 'P2D');
        const earliest = endOf('A');
        const { problems } = run([
            entry('A', { start: { earliest: [day('03-02')] }, effort: 'P2D' }),
            entry('D', {
                start: { earliest: [earliest] },
                end: { latest: [latest] },
                effort: 'P3D',
            }),
        ]);
        expect(problems[0].code).toBe('conflict');
        expect(problems[0].limits).toEqual([latest, earliest]);
        expect(problems[0].limits[0]).toBe(latest);
    });
});
