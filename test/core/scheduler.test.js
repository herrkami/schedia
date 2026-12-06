import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { State } from '../../src/core/state.js';
import { schedule } from '../../src/core/scheduler.js';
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
const anchor = (ref, edge, gap = 'PT0S', side = 'after') => ({
    ref,
    edge,
    side,
    gap: Temporal.Duration.from(gap),
    gapIn: null,
});
const endOf = (ref, gap, side) => anchor(ref, 'end', gap, side);
const startOf = (ref, gap, side) => anchor(ref, 'start', gap, side);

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

    test('pushes a dependent behind its anchor', () => {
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

    test('the latest of several anchors wins', () => {
        const { state } = run([
            entry('A', { start: { earliest: [day('03-01')] }, effort: 'P2D' }),
            entry('C', { start: { earliest: [day('03-01')] }, effort: 'P6D' }),
            entry('B', { start: { earliest: [endOf('A'), endOf('C')] } }),
        ]);
        expect(span(state, 'B')[0]).toBe('2026-03-07T00:00:00Z');
    });

    test('a start anchor uses the start of the anchored entry', () => {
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

    test('skips an unknown anchor and reports it', () => {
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

    test('a cyclic entry still follows anchors to scheduled entries', () => {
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
    test('anchors see the last end', () => {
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
    test('a start anchor resolves to the first ScheduledSlot start', () => {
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
    test('zero effort is a problem and places nothing', () => {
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
    test('an effort in months is a problem and places nothing', () => {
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

describe('schedule gaps', () => {
    const a = () =>
        entry('A', { start: { earliest: [day('03-01')] }, effort: 'P2D' });

    test('a gap after an edge adds elapsed time', () => {
        const { state } = run([
            a(),
            entry('B', { start: { earliest: [endOf('A', 'P2D')] } }),
        ]);
        expect(span(state, 'B')[0]).toBe('2026-03-05T00:00:00Z');
    });

    test('a gap before an edge subtracts elapsed time', () => {
        const { state } = run([
            a(),
            entry('B', { start: { earliest: [endOf('A', 'P1D', 'before')] } }),
        ]);
        expect(span(state, 'B')[0]).toBe('2026-03-02T00:00:00Z');
    });

    test('a day of gap is 24 hours across the spring change', () => {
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
        const inOffice = (ref, gap) => ({
            ...endOf(ref, gap),
            gapIn: 'office',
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

        test('a gap counts only the TimeSet time', () => {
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
            expect(state.entry('A').latestEnd).toEqual(
                at('2026-03-06T16:00:00Z'),
            );
        });

        test('an unknown TimeSet is a problem and the limit is unusable', () => {
            const { state, problems } = runWithOffice([
                a(),
                entry('B', {
                    start: {
                        earliest: [{ ...endOf('A', 'PT8H'), gapIn: 'lab' }],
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

    test('a task with an earliest start is placed from it even if late', () => {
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

    test('start and end anchors to a milestone are its instant', () => {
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

    test('unusable earliest start limits give missing-limit and no placement', () => {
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
        expect(state.entry('B').latestEnd).toBe(null);
        expect(state.entry('B').slack).toBe(null);
    });

    test('unusable latest end limits without an earliest start give missing-limit', () => {
        const { state, problems } = scheduled([
            entry('A', { start: { earliest: [day('12-01')] } }),
            entry('C', { end: { latest: [endOf('X'), endOf('A', 'P1M')] } }),
        ]);
        expect(problems.map((p) => [p.code, p.ids])).toEqual([
            ['unknown-ref', ['C', 'X']],
            ['non-exact-gap', ['C']],
            ['missing-limit', ['C']],
        ]);
        expect(state.entry('C').scheduled).toEqual([]);
        expect(state.entry('C').latestEnd).toBe(null);
        expect(state.entry('C').slack).toBe(null);
    });
});

const scheduledEndOf = (state, id) => state.entry(id).scheduled.at(-1).end;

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

const slackOf = (state, id) => state.entry(id).slack?.toString() ?? null;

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

describe('schedule latest end and slack', () => {
    test('slack is the time between earliest and latest start', () => {
        const { state } = run([
            entry('A', {
                start: { earliest: [day('12-01')] },
                end: { latest: [day('12-05')] },
            }),
        ]);
        expect(state.entry('A').latestEnd).toEqual(day('12-05'));
        expect(slackOf(state, 'A')).toBe('P3D');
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
        expect(slackOf(state, 'A')).toBe('PT16H');
    });

    test('a latest end limit of a dependent gives its target negative slack', () => {
        const { state, problems } = run([
            entry('A', { start: { earliest: [day('12-01')] } }),
            entry('B', {
                start: { earliest: [endOf('A')] },
                end: { latest: [day('12-02')] },
            }),
        ]);
        expect(slackOf(state, 'B')).toBe('-P1D');
        expect(slackOf(state, 'A')).toBe('-P1D');
        expect(state.entry('A').latestEnd).toEqual(day('12-01'));
        expect(problems).toEqual([
            {
                code: 'late',
                message: 'B ends 1d after its limit 2026-12-02',
                ids: ['B'],
            },
        ]);
    });

    test('an end anchor limits every PlannedSlot of its target', () => {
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
        expect(state.entry('X').latestEnd).toEqual(day('12-05'));
        expect(slackOf(state, 'X')).toBe('P1D');
    });

    test('a start anchor limits only the first PlannedSlot', () => {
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
        // X#0 must start by 12-05, so end by 12-06
        expect(state.entry('X').latestEnd).toBe(null);
        expect(slackOf(state, 'X')).toBe('P3D');
    });

    test('a start anchor with a gap limits through availability', () => {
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
        // D starts by Tue 10:00, so X starts by Tue 09:00, ends by Tue 17:00
        expect(state.entry('X').latestEnd).toEqual(at('2026-12-08T17:00Z'));
        expect(slackOf(state, 'X')).toBe('PT16H');
    });

    test('a latest end anchor never moves its target', () => {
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
        expect(state.entry('X').latestEnd).toBe(null);
        expect(slackOf(state, 'X')).toBe(null);
        expect(slackOf(state, 'D')).toBe('-P1D');
        expect(problems).toEqual([
            {
                code: 'late',
                message: 'D ends 1d after its limit X.start',
                ids: ['D'],
            },
        ]);
    });

    test('late names an anchor with its gap, once per missed limit', () => {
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
        expect(state.entry('C').latestEnd).toEqual(day('12-15'));
        // now (01-01) is C's earliest start; its latest start is 12-14
        expect(slackOf(state, 'C')).toBe('P347D');
        expect(slackOf(state, 'D')).toBe('PT0S');
        expect(slackOf(state, 'M')).toBe(null);
    });

    describe("a group passes its dependents' limits to its end.latest anchors", () => {
        const entries = (dependentUntil) => [
            entry('A', { start: { earliest: [day('12-01')] } }),
            entry('C', { start: { earliest: [day('12-02')] }, effort: 'P2D' }),
            entry('P', {
                kind: 'group',
                start: { earliest: [startOf('A')] },
                end: { latest: [endOf('C')] },
            }),
            entry('D', {
                start: { earliest: [endOf('P')] },
                end: { latest: [dependentUntil] },
            }),
        ];

        test('tight', () => {
            const { state } = run(entries(day('12-05')));
            expect(state.entry('C').latestEnd).toEqual(day('12-04'));
            expect(slackOf(state, 'C')).toBe('PT0S');
            expect(state.entry('P').latestEnd).toEqual(day('12-04'));
            expect(slackOf(state, 'P')).toBe(null);
            expect(state.entry('A').latestEnd).toBe(null);
            expect(slackOf(state, 'A')).toBe(null);
        });

        test('with room', () => {
            const { state } = run(entries(day('12-10')));
            expect(state.entry('C').latestEnd).toEqual(day('12-09'));
            expect(slackOf(state, 'C')).toBe('P5D');
        });
    });

    test('a group passes its fixed latest end to its end.latest anchors', () => {
        const { state } = run([
            entry('C', { start: { earliest: [day('12-02')] }, effort: 'P2D' }),
            entry('P', {
                kind: 'group',
                start: { earliest: [day('12-01')] },
                end: { latest: [endOf('C'), day('12-03')] },
            }),
        ]);
        expect(state.entry('C').latestEnd).toEqual(day('12-03'));
        expect(slackOf(state, 'C')).toBe('-P1D');
    });

    test('a group follows its child moved by final placement', () => {
        const { state } = run([
            entry('C', { end: { latest: [day('12-10')] } }),
            entry('P', {
                kind: 'group',
                start: { earliest: [day('12-01')] },
                end: { latest: [endOf('C')] },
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
            entry('P', {
                kind: 'group',
                start: { earliest: [startOf('A')] },
                end: { latest: [endOf('C')] },
            }),
        ]);
        expect(problems).toEqual([]);
        const result = (id) => [
            ...span(state, id),
            state.entry(id).latestEnd.toString(),
            slackOf(state, id),
        ];
        expect(result('A')).toEqual([
            '2026-12-07T00:00:00Z',
            '2026-12-07T14:00:00Z',
            '2026-12-16T16:00:00Z',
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
            'P350DT21H',
        ]);
        expect(result('M')).toEqual([
            '2026-12-18T00:00:00Z',
            '2026-12-18T00:00:00Z',
            '2026-12-18T00:00:00Z',
            null,
        ]);
        expect(result('P')).toEqual([
            '2026-12-07T00:00:00Z',
            '2026-12-18T00:00:00Z',
            '2026-12-18T00:00:00Z',
            null,
        ]);
    });

    test('cycle members have no latest end and no slack', () => {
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
        for (const id of ['A', 'B']) {
            expect(state.entry(id).latestEnd).toBe(null);
            expect(slackOf(state, id)).toBe(null);
        }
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
        expect(slackOf(state, 'A')).toBe('P5D');
    });

    test('a gap in months is a problem and the limit is unusable', () => {
        const { state, problems } = run([
            entry('A', { start: { earliest: [day('12-01')] } }),
            entry('B', {
                start: { earliest: [day('12-03'), endOf('A', 'P1M')] },
                end: { latest: [day('12-10')] },
            }),
        ]);
        expect(problems).toEqual([
            {
                code: 'non-exact-gap',
                message: 'B has a gap in months or years to A',
                ids: ['B'],
            },
        ]);
        expect(span(state, 'B')[0]).toBe('2026-12-03T00:00:00Z');
        expect(slackOf(state, 'A')).toBe(null);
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
        test('an entry without an earliest start places its PlannedSlots back to back', () => {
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

describe('schedule from now', () => {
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

    test('remaining effort starts at now after the done part', () => {
        const { state } = runAt([
            withProgress(
                50,
                entry('A', {
                    start: { earliest: [day('03-01')] },
                    effort: 'P4D',
                }),
            ),
        ]);
        expect(slots(state, 'A')).toEqual(
            days(['03-01', '03-03'], ['03-05', '03-07']),
        );
    });

    test('remaining effort continues the done part when now lies before its end', () => {
        const state = new State({ now: day('03-02') });
        state.replaceAll([
            withProgress(
                50,
                entry('A', {
                    start: { earliest: [day('03-01')] },
                    effort: 'P4D',
                }),
            ),
        ]);
        schedule(state);
        expect(slots(state, 'A')).toEqual(days(['03-01', '03-05']));
    });

    test('a not-started entry whose earliest start has passed starts at now', () => {
        const { state } = runAt([
            entry('A', { start: { earliest: [day('03-01')] }, effort: 'P2D' }),
        ]);
        expect(slots(state, 'A')).toEqual(days(['03-05', '03-07']));
    });

    test('a fully done entry ignores now', () => {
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
        expect(slackOf(state, 'A')).toBe(null);
        expect(problems).toEqual([]);
    });

    test('remaining effort without an earliest start starts at now when its latest end is too close', () => {
        const { state, problems } = runAt([
            withProgress(
                50,
                entry('A', { effort: 'P4D', end: { latest: [day('03-06')] } }),
            ),
        ]);
        // done part 03-03..03-05, remaining effort 03-05..03-07
        expect(slots(state, 'A')).toEqual(days(['03-03', '03-07']));
        expect(problems.map((p) => p.message)).toEqual([
            'A ends 1d after its limit 2026-03-06',
        ]);
    });

    test('remaining effort without an earliest start ends at its latest end when it fits', () => {
        const { state, problems } = runAt([
            withProgress(
                50,
                entry('A', { effort: 'P4D', end: { latest: [day('03-10')] } }),
            ),
        ]);
        expect(slots(state, 'A')).toEqual(days(['03-06', '03-10']));
        expect(slackOf(state, 'A')).toBe('P3D');
        expect(problems).toEqual([]);
    });

    test('now inside unavailable time starts at the next available instant', () => {
        const allDay = [['00:00', '24:00']];
        const weekdaysAllDay = TimeSet.weekly(
            { mon: allDay, tue: allDay, wed: allDay, thu: allDay, fri: allDay },
            'UTC',
        );
        const state = new State({
            now: day('03-07'),
            timeZone: 'UTC',
            availability: weekdaysAllDay,
        });
        state.replaceAll([
            entry('A', { start: { earliest: [day('03-02')] }, effort: 'P2D' }),
        ]);
        schedule(state);
        expect(slots(state, 'A')).toEqual(days(['03-09', '03-11']));
    });

    test('slack counts from now for the remaining effort', () => {
        const { state } = runAt([
            entry('A', {
                start: { earliest: [day('03-01')] },
                effort: 'P2D',
                end: { latest: [day('03-10')] },
            }),
        ]);
        expect(slackOf(state, 'A')).toBe('P3D');
    });

    test('latest start counts only the remaining effort', () => {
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
        // remaining effort from now (03-05) to its latest start (03-08)
        expect(slackOf(state, 'A')).toBe('P3D');
    });

    describe("a started entry meets a dependent's .start limit", () => {
        const entries = (progress) => [
            withProgress(
                progress,
                entry('A', {
                    start: { earliest: [day('03-01')] },
                    effort: 'P4D',
                    end: { latest: [day('03-20')] },
                }),
            ),
            entry('B', {
                start: { earliest: [startOf('A', 'P1D')] },
                effort: 'P1D',
                end: { latest: [day('03-02')] },
            }),
        ];

        test('started', () => {
            const { state } = runAt(entries(25));
            expect(state.entry('A').latestEnd).toEqual(day('03-20'));
        });

        test('not started', () => {
            const { state } = runAt(entries(0));
            expect(state.entry('A').latestEnd).toEqual(day('03-04'));
        });
    });

    test('milestones and groups ignore now', () => {
        const { state } = runAt([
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
    });

    describe('PlannedSlots of one entry', () => {
        test('remaining efforts without an earliest start move forward from now one after another', () => {
            const { state, problems } = runAt([
                twoPlanned('X', [
                    { effort: 'P1D', end: { latest: [day('03-06')] } },
                    { effort: 'P1D', end: { latest: [day('03-06')] } },
                ]),
            ]);
            expect(slots(state, 'X')).toEqual(
                days(['03-05', '03-06'], ['03-06', '03-07']),
            );
            expect(problems.map((p) => p.message)).toEqual([
                'X ends 1d after its limit 2026-03-06',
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
                days(['03-01', '03-03'], ['03-05', '03-07']),
            );
        });

        test('a PlannedSlot that places nothing keeps the sequence with an earliest start', () => {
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

        test('a PlannedSlot that places nothing keeps the sequence without an earliest start', () => {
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

        test('slack with an earliest start counts from the previous PlannedSlot end', () => {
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
            // X#1: earliest start 03-07 after X#0, latest start 03-09
            expect(slackOf(state, 'X')).toBe('P2D');
        });

        test('with an earliest start, a PlannedSlot ends by the next one latest start', () => {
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
            expect(state.entry('A').latestEnd).toEqual(day('03-08'));
            // A: from now (03-05) to its latest start 03-07
            expect(slackOf(state, 'A')).toBe('P2D');
        });

        test('slack without an earliest start ends by the next PlannedSlot latest start', () => {
            const { state } = runAt([
                twoPlanned('X', [
                    { effort: 'P1D', end: { latest: [day('03-10')] } },
                    { effort: 'P1D', end: { latest: [day('03-10')] } },
                ]),
            ]);
            // X#0: from now (03-05) to its latest start 03-08, before X#1's 03-09
            expect(slackOf(state, 'X')).toBe('P3D');
        });
    });
});

describe('latestEndSetBy', () => {
    const chainWithLatestEnd = (latestEndOfB) => [
        entry('A', {
            start: { earliest: [day('03-01')] },
            effort: 'P1D',
            end: { latest: [day('03-10')] },
        }),
        entry('B', {
            start: { earliest: [endOf('A')] },
            effort: 'P3D',
            end: { latest: [day(latestEndOfB)] },
        }),
    ];

    test('an own latest end limit wins a tie over a dependent', () => {
        const { state } = run(chainWithLatestEnd('03-13'));
        expect(state.entry('A').latestEnd).toEqual(day('03-10'));
        expect(state.entry('A').latestEndSetBy).toEqual({
            limit: day('03-10'),
        });
    });

    test('a dependent sets it when its limit is earlier', () => {
        const { state } = run(chainWithLatestEnd('03-12'));
        expect(state.entry('A').latestEnd).toEqual(day('03-09'));
        expect(state.entry('A').latestEndSetBy).toEqual({ dependent: 'B' });
    });

    test('a group passing a limit on is the cause', () => {
        const { state } = run([
            entry('A', { start: { earliest: [day('03-01')] }, effort: 'P1D' }),
            entry('G', {
                kind: 'group',
                start: { earliest: [startOf('A')] },
                end: { latest: [endOf('A')] },
            }),
            entry('C', {
                start: { earliest: [endOf('G')] },
                effort: 'P1D',
                end: { latest: [day('03-05')] },
            }),
        ]);
        expect(state.entry('A').latestEnd).toEqual(day('03-04'));
        expect(state.entry('A').latestEndSetBy).toEqual({ dependent: 'G' });
    });

    test('an own end.latest anchor is named by its limit', () => {
        const limit = startOf('C', 'P1D');
        const { state } = run([
            entry('C', { start: { earliest: [day('03-10')] }, effort: 'P1D' }),
            entry('A', {
                start: { earliest: [day('03-01')] },
                effort: 'P1D',
                end: { latest: [day('03-20'), limit] },
            }),
        ]);
        expect(state.entry('A').latestEnd).toEqual(day('03-11'));
        expect(state.entry('A').latestEndSetBy).toEqual({
            limit,
        });
        expect(state.entry('A').latestEndSetBy.limit).toBe(limit);
    });

    test('is null without a latest end', () => {
        const { state } = run([
            entry('A', { start: { earliest: [day('03-01')] }, effort: 'P1D' }),
        ]);
        expect(state.entry('A').latestEnd).toBe(null);
        expect(state.entry('A').latestEndSetBy).toBe(null);
    });
});

describe('A limit that moves with its target', () => {
    test('a dependent whose end.latest anchors the target does not limit it', () => {
        const { state, problems } = run([
            entry('A', { start: { earliest: [day('03-02')] }, effort: 'P2D' }),
            entry('D', {
                start: { earliest: [endOf('A')] },
                end: { latest: [endOf('A', 'P2D')] },
                effort: 'P3D',
            }),
        ]);
        expect(state.entry('A').latestEnd).toBeNull();
        expect(state.entry('A').latestEndSetBy).toBeNull();
        expect(problems.flatMap((p) => p.ids)).toEqual(['D']);
    });

    test('nor does one whose end.latest anchors an entry the target pushes', () => {
        const { state } = run([
            entry('A', { start: { earliest: [day('03-02')] }, effort: 'P2D' }),
            entry('B', { start: { earliest: [endOf('A')] }, effort: 'P1D' }),
            entry('D', {
                start: { earliest: [endOf('A')] },
                end: { latest: [endOf('B', 'P1D')] },
                effort: 'P3D',
            }),
        ]);
        expect(state.entry('A').latestEnd).toBeNull();
    });

    test('a limit passed on through a chain stops at what it moves with', () => {
        const { state } = run([
            entry('A', { start: { earliest: [day('03-02')] }, effort: 'P2D' }),
            entry('C', { start: { earliest: [endOf('A')] }, effort: 'P1D' }),
            entry('D', {
                start: { earliest: [endOf('C')] },
                end: { latest: [endOf('A', 'P2D')] },
                effort: 'P3D',
            }),
        ]);
        expect(state.entry('C').latestEndSetBy).toEqual({ dependent: 'D' });
        expect(state.entry('A').latestEnd).toBeNull();
    });

    test('a fixed latest end still limits the target through the dependent', () => {
        const { state } = run([
            entry('A', { start: { earliest: [day('03-02')] }, effort: 'P2D' }),
            entry('D', {
                start: { earliest: [endOf('A')] },
                end: { latest: [day('03-06')] },
                effort: 'P3D',
            }),
        ]);
        expect(state.entry('A').latestEnd).toEqual(day('03-03'));
        expect(state.entry('A').latestEndSetBy).toEqual({ dependent: 'D' });
    });
});
