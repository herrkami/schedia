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
const startOf = (ref) => ({ ref, at: 'start' });

function run(entries, timeZone = 'UTC') {
    const state = new State({ timeZone });
    state.replaceAll(entries);
    const result = schedule(state);
    return { state, ...result };
}

const span = (state, id) => {
    const [slot] = state.entry(id).scheduled;
    return [slot.start.toString(), slot.end.toString()];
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
        expect(problems[0].message).toContain('2 days');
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

    test('unusable from bounds give missing-bound without late placement', () => {
        const { state, problems } = scheduled([
            entry('B', { from: [endOf('X')], until: [day('12-18')] }),
        ]);
        expect(problems.map((p) => p.code)).toEqual([
            'unknown-ref',
            'missing-bound',
        ]);
        expect(state.entry('B').scheduled).toEqual([]);
    });
});

const scheduledEndOf = (state, id) => state.entry(id).scheduled.at(-1).end;
