import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { State } from '../../src/core/state.js';
import { schedule } from '../../src/core/scheduler.js';

const at = (iso) => Temporal.Instant.from(iso);

function entry(id, { effort = 'P1D', from = [], until = [] } = {}) {
    return {
        id,
        name: id,
        kind: 'task',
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
const endOf = (ref) => ({ ref, at: 'end' });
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

    test('reports missing-start and leaves scheduled empty', () => {
        const { state, problems } = run([
            entry('A'),
            entry('B', { from: [endOf('A')] }),
        ]);
        expect(state.entry('A').scheduled).toEqual([]);
        expect(state.entry('B').scheduled).toEqual([]);
        expect(problems.map((p) => [p.code, p.ids])).toEqual([
            ['missing-start', ['A']],
            ['missing-start', ['B']],
        ]);
    });

    test('a second run reports no change', () => {
        const { state } = run(chain());
        expect(schedule(state).changed.size).toBe(0);
    });

    test('an empty state yields nothing', () => {
        expect(run([])).toMatchObject({ changed: new Set(), problems: [] });
    });

    test('adds effort in the state time zone', () => {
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
            '2026-03-29T22:00:00Z',
        ]);
    });
});
