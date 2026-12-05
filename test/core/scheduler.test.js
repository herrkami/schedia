import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { State } from '../../src/core/state.js';
import { schedule } from '../../src/core/scheduler.js';
import { TimeSet } from '../../src/time/time_set.js';

const at = (iso) => Temporal.Instant.from(iso);

function entry(
    id,
    {
        kind = 'task',
        effort = kind === 'task' ? 'P1D' : 'PT0S',
        from = [],
        until = [],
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
                from,
                until,
            },
        ],
        scheduled: [],
        progress: 0,
        display: {},
    };
}

const day = (md) => at(`2026-${md}T00:00:00Z`);
const endOf = (ref, offset) =>
    offset
        ? { ref, at: 'end', offset: Temporal.Duration.from(offset) }
        : { ref, at: 'end' };
const startOf = (ref, offset) =>
    offset
        ? { ref, at: 'start', offset: Temporal.Duration.from(offset) }
        : { ref, at: 'start' };

function run(entries, timeZone = 'UTC') {
    const state = new State({ timeZone });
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
        entry('A', { from: [day('03-01')], effort: 'P6D' }),
        entry('B', { from: [day('03-05'), endOf('A')], effort: 'P5D' }),
    ];

    test('pushes a dependent behind its reference', () => {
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

    test('moves a dependent back to its own from', () => {
        const [a, b] = chain();
        const state = new State();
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

    test('the latest of several references wins', () => {
        const { state } = run([
            entry('A', { from: [day('03-01')], effort: 'P2D' }),
            entry('C', { from: [day('03-01')], effort: 'P6D' }),
            entry('B', { from: [endOf('A'), endOf('C')] }),
        ]);
        expect(span(state, 'B')[0]).toBe('2026-03-07T00:00:00Z');
    });

    test('a start reference uses the start of the referenced entry', () => {
        const { state } = run([
            entry('A', { from: [day('03-04')], effort: 'P6D' }),
            entry('B', { from: [startOf('A')] }),
        ]);
        expect(span(state, 'B')[0]).toBe('2026-03-04T00:00:00Z');
    });

    test('reports an end after until as late', () => {
        const { problems } = run([
            entry('B', {
                from: [day('03-07')],
                effort: 'P5D',
                until: [day('03-10')],
            }),
        ]);
        expect(problems).toHaveLength(1);
        expect(problems[0]).toMatchObject({ code: 'late', ids: ['B'] });
        expect(problems[0].message).toBe(
            'B ends 2d after its until bound 2026-03-10',
        );
    });

    test('skips an unknown reference and reports it', () => {
        const { state, problems } = run([
            entry('B', { from: [day('03-05'), endOf('X')] }),
        ]);
        expect(problems).toEqual([
            expect.objectContaining({ code: 'unknown-ref', ids: ['B', 'X'] }),
        ]);
        expect(span(state, 'B')[0]).toBe('2026-03-05T00:00:00Z');
    });

    test('reports one cycle problem and schedules from fixed bounds', () => {
        const { state, problems } = run([
            entry('A', { from: [day('03-01'), endOf('B')] }),
            entry('B', { from: [day('03-03'), endOf('A')] }),
        ]);
        expect(problems).toHaveLength(1);
        expect(problems[0]).toMatchObject({ code: 'cycle', ids: ['A', 'B'] });
        expect(span(state, 'A')[0]).toBe('2026-03-01T00:00:00Z');
        expect(span(state, 'B')[0]).toBe('2026-03-03T00:00:00Z');
    });

    test('an entry behind a cycle is not a cycle member and follows it', () => {
        const { state, problems } = run([
            entry('A', { from: [day('03-01'), endOf('B')] }),
            entry('B', { from: [day('03-03'), endOf('A')] }),
            entry('D', { from: [endOf('A')] }),
        ]);
        expect(problems).toHaveLength(1);
        expect(problems[0]).toMatchObject({ code: 'cycle', ids: ['A', 'B'] });
        expect(span(state, 'D')[0]).toBe(span(state, 'A')[1]);
    });

    test('a cyclic entry still follows references to scheduled entries', () => {
        const { state } = run([
            entry('P', { from: [day('03-10')] }),
            entry('A', { from: [day('03-01'), endOf('P'), endOf('B')] }),
            entry('B', { from: [endOf('A')] }),
        ]);
        expect(span(state, 'A')[0]).toBe('2026-03-11T00:00:00Z');
    });

    test('reports missing-bound and leaves scheduled empty', () => {
        const { state, problems } = run([
            entry('A'),
            entry('B', { from: [endOf('A')] }),
        ]);
        expect(state.entry('A').scheduled).toEqual([]);
        expect(state.entry('B').scheduled).toEqual([]);
        expect(problems.map((p) => [p.code, p.ids])).toEqual([
            ['missing-bound', ['A']],
            ['missing-bound', ['B']],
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
                    from: [at('2026-03-28T23:00:00Z')],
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
        const state = new State({ timeZone: 'UTC', availability });
        state.replaceAll(entries);
        return { state, ...schedule(state) };
    }

    test('effort across a weekend gives two ScheduledSlots', () => {
        const { state } = scheduled(
            [entry('A', { effort: 'PT16H', from: [at('2026-12-04T09:00Z')] })],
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
            [entry('A', { effort: 'PT1H', from: [at('2026-12-05T12:00Z')] })],
            weekdays,
        );
        expect(state.entry('A').scheduled[0].start).toEqual(
            at('2026-12-07T09:00Z'),
        );
    });
    test('references see the last end', () => {
        const { state } = scheduled(
            [
                entry('A', {
                    effort: 'PT16H',
                    from: [at('2026-12-04T09:00Z')],
                }),
                entry('B', { effort: 'PT1H', from: [endOf('A')] }),
            ],
            weekdays,
        );
        expect(state.entry('B').scheduled[0].start).toEqual(
            at('2026-12-08T09:00Z'),
        );
    });
    test('no-available-time terminates', () => {
        const { state, problems } = scheduled(
            [entry('A', { effort: 'PT1H', from: [at('2026-01-01T00:00Z')] })],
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
                    from: [at('2026-12-04T09:00Z')],
                    until: [at('2026-12-05T00:00Z')],
                }),
            ],
            weekdays,
        );
        expect(problems.map((p) => p.code)).toEqual(['late']);
    });
    test('effort in always-available time is exact across DST', () => {
        const state = new State({ timeZone: 'Europe/Berlin' });
        state.replaceAll([
            entry('A', { effort: 'P2D', from: [at('2026-03-27T23:00Z')] }),
        ]);
        schedule(state);
        expect(state.entry('A').scheduled[0].end).toEqual(
            at('2026-03-29T23:00Z'),
        );
    });
    test('a start reference resolves to the first ScheduledSlot start', () => {
        const { state } = scheduled(
            [
                entry('A', {
                    effort: 'PT16H',
                    from: [at('2026-12-04T09:00Z')],
                }),
                entry('B', { effort: 'PT1H', from: [startOf('A')] }),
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
            entry('A', { effort: 'PT0S', from: [at('2026-12-04T09:00Z')] }),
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
            entry('A', { effort: 'P1M', from: [at('2026-12-04T09:00Z')] }),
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
    const a = () => entry('A', { from: [day('03-01')], effort: 'P2D' });

    test('a positive offset adds elapsed time to the reference', () => {
        const { state } = run([a(), entry('B', { from: [endOf('A', 'P2D')] })]);
        expect(span(state, 'B')[0]).toBe('2026-03-05T00:00:00Z');
    });

    test('a negative offset subtracts elapsed time', () => {
        const { state } = run([
            a(),
            entry('B', { from: [endOf('A', '-P1D')] }),
        ]);
        expect(span(state, 'B')[0]).toBe('2026-03-02T00:00:00Z');
    });

    test('a day of offset is 24 hours across the spring change', () => {
        const { state } = run(
            [
                entry('A', {
                    from: [at('2026-03-28T10:00:00Z')],
                    effort: 'PT1H',
                }),
                entry('B', { from: [endOf('A', 'P1D')] }),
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
        const state = new State({ timeZone: 'UTC', availability });
        state.replaceAll(entries);
        return { state, ...schedule(state) };
    }

    test('a task with only until ends at it', () => {
        const { state, problems } = scheduled([
            entry('C', { until: [day('12-18')], effort: 'PT3H' }),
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

    test('a task with only until ends in the last available time before it', () => {
        const { state } = scheduled(
            [entry('C', { until: [at('2026-12-19T12:00Z')], effort: 'PT3H' })],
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

    test('a task with only until and no available time', () => {
        const { state, problems } = scheduled(
            [entry('C', { until: [day('12-18')], effort: 'PT3H' })],
            TimeSet.never,
        );
        expect(problems.map((p) => p.code)).toEqual(['no-available-time']);
        expect(state.entry('C').scheduled).toEqual([]);
    });

    test('a task with from is placed from it even if late', () => {
        const { state, problems } = scheduled([
            entry('B', {
                from: [day('12-10')],
                until: [at('2026-12-10T04:00Z')],
                effort: 'PT8H',
            }),
        ]);
        expect(state.entry('B').scheduled[0].start).toEqual(day('12-10'));
        expect(problems.map((p) => p.code)).toEqual(['late']);
    });

    test('a milestone with from sits at its earliest start', () => {
        const { state, problems } = scheduled([
            entry('A', { from: [day('12-01')], effort: 'P2D' }),
            entry('M', { kind: 'milestone', from: [endOf('A')] }),
        ]);
        expect(problems).toEqual([]);
        expect(state.entry('M').scheduled).toEqual([
            { planned: 'M#0', start: day('12-03'), end: day('12-03') },
        ]);
    });

    test('a milestone with only until sits at it, ignoring availability', () => {
        const { state } = scheduled(
            [entry('M', { kind: 'milestone', until: [day('12-19')] })],
            weekdays,
        );
        expect(state.entry('M').scheduled).toEqual([
            { planned: 'M#0', start: day('12-19'), end: day('12-19') },
        ]);
    });

    test('start and end references to a milestone are its instant', () => {
        const { state } = scheduled([
            entry('M', { kind: 'milestone', until: [day('12-18')] }),
            entry('D', { from: [endOf('M')] }),
            entry('E', { from: [startOf('M')] }),
        ]);
        expect(state.entry('D').scheduled[0].start).toEqual(day('12-18'));
        expect(state.entry('E').scheduled[0].start).toEqual(day('12-18'));
    });

    test('a group spans its bounds, ignoring availability', () => {
        const { state, problems } = scheduled(
            [
                entry('A', {
                    from: [at('2026-12-04T09:00Z')],
                    effort: 'PT16H',
                }),
                entry('C', { from: [endOf('A')], effort: 'PT8H' }),
                entry('P', {
                    kind: 'group',
                    from: [startOf('A')],
                    until: [endOf('C')],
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
            entry('A', { from: [day('12-01')] }),
            entry('C', { from: [endOf('A')], effort: 'P2D' }),
            entry('P', {
                kind: 'group',
                from: [startOf('A')],
                until: [endOf('C')],
            }),
            entry('D', { from: [endOf('P')] }),
        ]);
        expect(state.entry('D').scheduled[0].start).toEqual(
            scheduledEndOf(state, 'C'),
        );
    });

    test('a group ending before it starts is empty-group', () => {
        const { state, problems } = scheduled([
            entry('A', { from: [day('12-10')] }),
            entry('C', { from: [day('12-01')] }),
            entry('P', {
                kind: 'group',
                from: [startOf('A')],
                until: [endOf('C')],
            }),
        ]);
        expect(problems.map((p) => [p.code, p.ids])).toEqual([
            ['empty-group', ['P']],
        ]);
        expect(state.entry('P').scheduled).toEqual([]);
    });

    test('unusable from bounds give missing-bound and no placement', () => {
        const { state, problems } = scheduled([
            entry('B', { from: [endOf('X')], until: [day('12-18')] }),
        ]);
        expect(problems.map((p) => p.code)).toEqual([
            'unknown-ref',
            'missing-bound',
        ]);
        expect(state.entry('B').scheduled).toEqual([]);
        expect(state.entry('B').latestEnd).toBe(null);
        expect(state.entry('B').slack).toBe(null);
    });

    test('unusable until bounds without from give missing-bound', () => {
        const { state, problems } = scheduled([
            entry('A', { from: [day('12-01')] }),
            entry('C', { until: [endOf('X'), endOf('A', 'P1M')] }),
        ]);
        expect(problems.map((p) => [p.code, p.ids])).toEqual([
            ['unknown-ref', ['C', 'X']],
            ['non-exact-offset', ['C']],
            ['missing-bound', ['C']],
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
    const state = new State({ timeZone: 'UTC', availability });
    state.replaceAll(entries);
    return { state, ...schedule(state) };
}

const slackOf = (state, id) => state.entry(id).slack?.toString() ?? null;

function twoPlanned(id, plannedSpecs) {
    return {
        ...entry(id),
        planned: plannedSpecs.map(({ effort, from = [], until = [] }, i) => ({
            id: `${id}#${i}`,
            effort: Temporal.Duration.from(effort),
            from,
            until,
        })),
    };
}

describe('schedule latest end and slack', () => {
    test('slack is the time between earliest and latest start', () => {
        const { state } = run([
            entry('A', { from: [day('12-01')], until: [day('12-05')] }),
        ]);
        expect(state.entry('A').latestEnd).toEqual(day('12-05'));
        expect(slackOf(state, 'A')).toBe('P3D');
    });

    test('slack counts available time only', () => {
        const { state } = withAvailability(
            [
                entry('A', {
                    from: [at('2026-12-04T09:00Z')],
                    effort: 'PT8H',
                    until: [at('2026-12-08T17:00Z')],
                }),
            ],
            weekdays,
        );
        expect(slackOf(state, 'A')).toBe('PT16H');
    });

    test('an until bound of a dependent gives its target negative slack', () => {
        const { state, problems } = run([
            entry('A', { from: [day('12-01')] }),
            entry('B', { from: [endOf('A')], until: [day('12-02')] }),
        ]);
        expect(slackOf(state, 'B')).toBe('-P1D');
        expect(slackOf(state, 'A')).toBe('-P1D');
        expect(state.entry('A').latestEnd).toEqual(day('12-01'));
        expect(problems).toEqual([
            {
                code: 'late',
                message: 'B ends 1d after its until bound 2026-12-02',
                ids: ['B'],
            },
        ]);
    });

    test('an end reference limits every PlannedSlot of its target', () => {
        const { state } = run([
            twoPlanned('X', [
                { effort: 'P1D', from: [day('12-02')] },
                { effort: 'P1D', from: [day('12-01')] },
            ]),
            entry('D', { from: [endOf('X')], until: [day('12-06')] }),
        ]);
        // X#0: latest start 12-04, earliest 12-02; X#1: 12-04 and 12-01
        expect(state.entry('X').latestEnd).toEqual(day('12-05'));
        expect(slackOf(state, 'X')).toBe('P2D');
    });

    test('a start reference limits only the first PlannedSlot', () => {
        const { state } = run([
            twoPlanned('X', [
                { effort: 'P1D', from: [day('12-02')] },
                { effort: 'P1D', from: [day('12-01')] },
            ]),
            entry('D', { from: [startOf('X')], until: [day('12-06')] }),
        ]);
        // X#0 must start by 12-05, so end by 12-06
        expect(state.entry('X').latestEnd).toBe(null);
        expect(slackOf(state, 'X')).toBe('P3D');
    });

    test('a start reference with an offset limits through availability', () => {
        const { state } = withAvailability(
            [
                entry('X', { from: [at('2026-12-04T09:00Z')], effort: 'PT8H' }),
                entry('D', {
                    from: [startOf('X', 'PT1H')],
                    effort: 'PT1H',
                    until: [at('2026-12-08T11:00Z')],
                }),
            ],
            weekdays,
        );
        // D starts by Tue 10:00, so X starts by Tue 09:00, ends by Tue 17:00
        expect(state.entry('X').latestEnd).toEqual(at('2026-12-08T17:00Z'));
        expect(slackOf(state, 'X')).toBe('PT16H');
    });

    test('an until reference never moves its target', () => {
        const { state, problems } = run([
            entry('X', { from: [day('12-05')] }),
            entry('D', {
                from: [day('12-01')],
                effort: 'P5D',
                until: [startOf('X')],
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
                message: 'D ends 1d after its until bound X.start',
                ids: ['D'],
            },
        ]);
    });

    test('late names a reference bound with its offset, once per missed bound', () => {
        const { problems } = run([
            entry('A', { from: [day('12-01')] }),
            entry('B', {
                from: [day('12-01')],
                effort: 'P4D',
                until: [endOf('A', 'P2D'), day('12-03'), day('12-09')],
            }),
        ]);
        expect(problems.map((p) => p.message)).toEqual([
            'B ends 1d after its until bound A.end + 2d',
            'B ends 2d after its until bound 2026-12-03',
        ]);
    });

    test('an entry without from moves earlier for a dependent', () => {
        const { state, problems } = run([
            entry('C', { until: [startOf('M')] }),
            entry('M', { kind: 'milestone', until: [day('12-18')] }),
            entry('D', { from: [endOf('C')], until: [day('12-16')] }),
        ]);
        expect(problems).toEqual([]);
        expect(scheduledEndOf(state, 'C')).toEqual(day('12-15'));
        expect(span(state, 'D')).toEqual([
            '2026-12-15T00:00:00Z',
            '2026-12-16T00:00:00Z',
        ]);
        expect(state.entry('C').latestEnd).toEqual(day('12-15'));
        expect(slackOf(state, 'C')).toBe(null);
        expect(slackOf(state, 'D')).toBe('PT0S');
        expect(slackOf(state, 'M')).toBe(null);
    });

    describe("a group passes its dependents' limits to its until targets", () => {
        const entries = (dependentUntil) => [
            entry('A', { from: [day('12-01')] }),
            entry('C', { from: [day('12-02')], effort: 'P2D' }),
            entry('P', {
                kind: 'group',
                from: [startOf('A')],
                until: [endOf('C')],
            }),
            entry('D', { from: [endOf('P')], until: [dependentUntil] }),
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

    test('a group passes its fixed until to its until targets', () => {
        const { state } = run([
            entry('C', { from: [day('12-02')], effort: 'P2D' }),
            entry('P', {
                kind: 'group',
                from: [day('12-01')],
                until: [endOf('C'), day('12-03')],
            }),
        ]);
        expect(state.entry('C').latestEnd).toEqual(day('12-03'));
        expect(slackOf(state, 'C')).toBe('-P1D');
    });

    test('a group follows its child moved by final placement', () => {
        const { state } = run([
            entry('C', { until: [day('12-10')] }),
            entry('P', {
                kind: 'group',
                from: [day('12-01')],
                until: [endOf('C')],
            }),
            entry('D', { from: [endOf('P')], until: [day('12-06')] }),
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
            entry('A', { from: [day('12-07')], effort: 'PT14H' }),
            entry('B', {
                effort: 'PT8H',
                from: [endOf('A'), day('12-08')],
                until: [startOf('M', '-P1D')],
            }),
            entry('C', { effort: 'PT3H', until: [startOf('M')] }),
            entry('M', { kind: 'milestone', until: [day('12-18')] }),
            entry('P', {
                kind: 'group',
                from: [startOf('A')],
                until: [endOf('C')],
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
            null,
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
                from: [day('03-01'), endOf('B')],
                until: [day('03-10')],
            }),
            entry('B', { from: [endOf('A')], until: [day('03-10')] }),
        ]);
        for (const id of ['A', 'B']) {
            expect(state.entry(id).latestEnd).toBe(null);
            expect(slackOf(state, id)).toBe(null);
        }
    });

    test('a changed until bound of a dependent lists the referenced entry', () => {
        const a = entry('A', { from: [day('12-01')] });
        const b = entry('B', { from: [endOf('A')], until: [day('12-10')] });
        const state = new State();
        state.replaceAll([a, b]);
        schedule(state);
        b.planned[0].until = [day('12-08')];
        const { changed } = schedule(state);
        expect([...changed].sort()).toEqual(['A', 'B']);
        expect(slackOf(state, 'A')).toBe('P5D');
    });

    test('an offset in months is a problem and the bound is unusable', () => {
        const { state, problems } = run([
            entry('A', { from: [day('12-01')] }),
            entry('B', {
                from: [day('12-03'), endOf('A', 'P1M')],
                until: [day('12-10')],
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
        expect(slackOf(state, 'A')).toBe(null);
    });

    test('each problem is reported once', () => {
        const { problems } = run([
            entry('A', { from: [day('03-01'), endOf('B')] }),
            entry('B', { from: [day('03-01'), endOf('A')] }),
            entry('C', { from: [endOf('X')], until: [day('03-01')] }),
            entry('D', {
                from: [day('03-01')],
                effort: 'P2D',
                until: [day('03-02')],
            }),
        ]);
        expect(problems.map((p) => p.code).sort()).toEqual([
            'cycle',
            'late',
            'missing-bound',
            'unknown-ref',
        ]);
    });

    describe('PlannedSlots of one entry', () => {
        test('an entry without from places its PlannedSlots back to back', () => {
            const { state } = run([
                twoPlanned('X', [
                    { effort: 'P1D', until: [day('03-10')] },
                    { effort: 'P1D', until: [day('03-10')] },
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

        test('an entry with from starts a PlannedSlot after the previous one', () => {
            const { state } = run([
                twoPlanned('X', [
                    { effort: 'P2D', from: [day('03-01')] },
                    { effort: 'P1D', from: [day('03-02')] },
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
