import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { State } from '../../src/core/state.js';
import { schedule } from '../../src/core/scheduler.js';
import {
    allowedEdgesOf,
    criticalLimitsOf,
    criticalDependenciesOf,
    slackOf,
} from '../../src/core/index.js';
import { parseEntry } from '../../src/spec/entry.js';
import { TimeSet } from '../../src/time/time_set.js';

const NOW = Temporal.Instant.from('2026-01-01T00:00:00Z');

function run(specs, availability, conflicts) {
    const state = new State({
        now: NOW,
        timeZone: 'UTC',
        availability,
        conflicts,
    });
    state.replaceAll(
        specs.map((spec) => {
            const { entry, problem } = parseEntry(spec, 'UTC');
            if (problem) throw new Error(problem.message);
            return entry;
        }),
    );
    schedule(state);
    return state;
}

const slack = (state, id) => slackOf(state, state.entry(id));
const durationText = (duration) => duration?.toString() ?? null;

const weekdays = TimeSet.weekly(
    Object.fromEntries(
        ['mon', 'tue', 'wed', 'thu', 'fri'].map((d) => [
            d,
            [['09:00', '17:00']],
        ]),
    ),
    'UTC',
);

describe('criticalLimitsOf', () => {
    const critical = (state, id) =>
        criticalLimitsOf(state, state.entry(id)).map(({ id, edge, limit }) => ({
            id,
            edge,
            limit: limit.ref ?? limit.toString(),
        }));

    test('an own latest time the entry reaches', () => {
        const state = run([
            {
                id: 'A',
                start: { earliest: '2026-12-01' },
                end: { latest: '2026-12-03' },
                effort: '2d',
            },
        ]);
        expect(critical(state, 'A')).toEqual([
            { id: 'A', edge: 'end', limit: '2026-12-03T00:00:00Z' },
        ]);
    });

    test('a latest dependency the entry reaches', () => {
        const state = run([
            { id: 'M', kind: 'milestone', start: { earliest: '2026-12-10' } },
            {
                id: 'B',
                start: { earliest: '2026-12-07' },
                end: { latest: '1d before M.start' },
                effort: '2d',
            },
        ]);
        expect(critical(state, 'B')).toEqual([
            { id: 'B', edge: 'end', limit: 'M' },
        ]);
    });

    test('the limit of an entry it pushes', () => {
        const state = run([
            { id: 'A', start: { earliest: '2026-12-01' }, effort: '1d' },
            {
                id: 'B',
                start: { earliest: 'A.end' },
                end: { latest: '2026-12-03' },
                effort: '1d',
            },
        ]);
        expect(critical(state, 'A')).toEqual([
            { id: 'B', edge: 'end', limit: '2026-12-03T00:00:00Z' },
        ]);
    });

    test('not the limit of an entry it pushes past its placement', () => {
        const state = run([
            { id: 'A', start: { earliest: '2026-12-01' }, effort: '1d' },
            {
                id: 'B',
                start: { earliest: 'A.end' },
                placement: '+2d',
                end: { latest: '2026-12-05' },
                effort: '1d',
            },
        ]);
        expect(critical(state, 'B')).toEqual([
            { id: 'B', edge: 'end', limit: '2026-12-05T00:00:00Z' },
        ]);
        expect(critical(state, 'A')).toEqual([]);
    });

    test('none with slack after', () => {
        const state = run([
            {
                id: 'A',
                start: { earliest: '2026-12-01' },
                end: { latest: '2026-12-05' },
                effort: '2d',
            },
        ]);
        expect(critical(state, 'A')).toEqual([]);
    });
});

describe('criticalDependenciesOf', () => {
    // Each as `<ref>><holder>`, over the holders' first start dependencies.
    const critical = (state, id) => {
        const found = criticalDependenciesOf(state, state.entry(id));
        return state.entries
            .flatMap((holder) =>
                holder.planned[0].start.earliest
                    .filter((limit) => found.has(limit))
                    .map((limit) => `${limit.ref}>${holder.id}`),
            )
            .sort();
    };

    test('the dependencies on the way to a limit without slack, not those with slack', () => {
        const state = run([
            { id: 'A', start: { earliest: '2026-12-01' }, effort: '1d' },
            { id: 'R', start: { earliest: 'A.end' }, effort: '2d' },
            {
                id: 'P',
                start: { earliest: ['A.end', 'R.end'] },
                end: { latest: '2026-12-05' },
                effort: '1d',
            },
        ]);
        expect(critical(state, 'A')).toEqual(['A>R', 'R>P']);
        expect(critical(state, 'R')).toEqual(['R>P']);
        expect(critical(state, 'P')).toEqual([]);
    });

    test('none into a limit that moves along with the pusher', () => {
        const state = run([
            { id: 'A', start: { earliest: '2026-12-01' }, effort: '1d' },
            {
                id: 'D',
                start: { earliest: 'A.end' },
                end: { latest: '2d after A.end' },
                effort: '4d',
            },
        ]);
        expect(critical(state, 'D')).toEqual([]);
        expect(critical(state, 'A')).toEqual([]);
    });

    test('none through a dependency that gave way', () => {
        const state = run(
            [
                { id: 'A', start: { earliest: '2026-12-01' }, effort: '2d' },
                {
                    id: 'B',
                    start: { earliest: 'A.end' },
                    end: { latest: '2026-12-03' },
                    effort: '1d',
                },
            ],
            undefined,
            'flag',
        );
        expect(state.givenWay.size).toBe(1);
        expect(critical(state, 'A')).toEqual([]);
    });
});

describe('slackOf', () => {
    test('a late entry has no slack after', () => {
        const state = run([
            { id: 'A', start: { earliest: '2026-12-07' }, effort: '2d' },
            {
                id: 'C',
                start: { earliest: 'A.end' },
                end: { latest: 'M.start' },
                effort: '5d',
            },
            {
                id: 'D',
                start: { earliest: ['A.end', '2026-12-10'] },
                end: { latest: '2d after A.end' },
                effort: '2d',
            },
            { id: 'M', kind: 'milestone', end: { latest: '2026-12-20' } },
        ]);
        expect(slack(state, 'D').after.sign).toBeLessThanOrEqual(0);
        // D's limit on A's end moves along with A: C's limit sets A's.
        expect(durationText(slack(state, 'A').after)).toBe('P6D');
    });

    test('slack after is the least over the entries it pushes', () => {
        const state = run([
            { id: 'A', start: { earliest: '2026-12-01' }, effort: '1d' },
            {
                id: 'B',
                start: { earliest: 'A.end' },
                end: { latest: '2026-12-06' },
                effort: '1d',
            },
        ]);
        expect(durationText(slack(state, 'A').after)).toBe('P3D');
        expect(durationText(slack(state, 'B').after)).toBe('P3D');
    });

    test('slack after adds the slack of the dependencies it pushes through', () => {
        const state = run([
            { id: 'A', start: { earliest: '2026-12-01' }, effort: '1d' },
            {
                id: 'B',
                start: { earliest: '1d after A.end' },
                placement: '+2d',
                effort: '1d',
            },
            {
                id: 'C',
                start: { earliest: ['B.end', '2026-12-08'] },
                end: { latest: '2026-12-10' },
                effort: '1d',
            },
        ]);
        // A ends 12-02; B starts 12-05 (1d offset, 2d placement), ends 12-06;
        // C starts 12-08 (2d after B), ends 12-09, 1d before its latest.
        expect(durationText(slack(state, 'C').after)).toBe('P1D');
        expect(durationText(slack(state, 'B').after)).toBe('P3D');
        expect(durationText(slack(state, 'A').after)).toBe('P5D');
    });

    test('a group moves only its pushed edges', () => {
        const state = run([
            { id: 'A', start: { earliest: '2026-12-01' }, effort: '1d' },
            { id: 'C', start: { earliest: '2026-12-02' }, effort: '2d' },
            {
                id: 'P',
                kind: 'group',
                start: { at: 'A.start' },
                end: { at: 'C.end' },
            },
            {
                id: 'D',
                start: { earliest: 'P.end' },
                end: { latest: '2026-12-10' },
                effort: '1d',
            },
        ]);
        expect(durationText(slack(state, 'C').after)).toBe('P5D');
        expect(slack(state, 'A').after).toBe(null);
    });

    test('an unusable dependency pushes nothing', () => {
        const state = run([
            { id: 'A', start: { earliest: '2026-12-01' }, effort: '1d' },
            {
                id: 'B',
                start: { earliest: ['2026-12-03', 'A.end'] },
                end: { latest: '2026-12-10' },
                effort: '1d',
            },
        ]);
        state.entry('B').planned[0].start.earliest[1].offset =
            Temporal.Duration.from('P1M');
        schedule(state);
        expect(slack(state, 'A').after).toBe(null);
    });

    test('slack before is the least of the earliest allowed start and latest dependencies on the entry', () => {
        const specs = (xStart) => [
            {
                id: 'B',
                start: { earliest: '2026-12-01' },
                placement: '+3d',
                effort: '1d',
            },
            {
                id: 'X',
                start: { earliest: xStart },
                end: { latest: { before: 'B.start' } },
                effort: '1d',
            },
        ];
        expect(durationText(slack(run(specs('2026-12-01')), 'B').before)).toBe(
            'P2D',
        );
        expect(durationText(slack(run(specs('2026-11-29')), 'B').before)).toBe(
            'P3D',
        );
    });

    describe('slack before stops counting a follower where its own limits hold it', () => {
        // A sits 2d after its earliest; X must end by F's start.
        const specs = (fStart, xEffort) => [
            {
                id: 'A',
                start: { earliest: '2026-12-01' },
                placement: '+2d',
                effort: '2d',
            },
            { id: 'F', start: { earliest: fStart }, effort: '2d' },
            {
                id: 'X',
                start: { earliest: '2026-12-01' },
                end: { latest: 'F.start' },
                effort: xEffort,
            },
        ];
        const before = (state) => durationText(slack(state, 'A').before);

        test('a follower held where it stands', () => {
            // F stays at its own day 5, so X ending there limits nothing.
            expect(before(run(specs(['A.end', '2026-12-05'], '4d')))).toBe(
                'P2D',
            );
        });

        test('a follower held after part of the way', () => {
            // F follows 1d back to day 4; X ends 1d before F's start.
            expect(before(run(specs(['A.end', '2026-12-04'], '3d')))).toBe(
                'P2D',
            );
        });

        test('a follower that follows all the way', () => {
            expect(before(run(specs('A.end', '3d')))).toBe('P1D');
        });
    });

    test('a group end moving along leaves its latest dependency out of slack before', () => {
        const state = run([
            {
                id: 'C',
                start: { earliest: '2026-12-01' },
                placement: '+2d',
                effort: '1d',
            },
            { id: 'A', start: { earliest: '2026-12-01' }, effort: '1d' },
            {
                id: 'P',
                kind: 'group',
                start: { at: 'A.start' },
                end: { at: 'C.end' },
            },
        ]);
        expect(durationText(slack(state, 'C').before)).toBe('P2D');
    });

    test('a follower moving along leaves its latest dependency out of slack before', () => {
        const state = run([
            {
                id: 'B',
                start: { earliest: '2026-12-01' },
                placement: '+3d',
                effort: '1d',
            },
            {
                id: 'Y',
                kind: 'milestone',
                start: { earliest: 'B.end' },
                end: { latest: '2d after B.end' },
            },
        ]);
        expect(durationText(slack(state, 'B').before)).toBe('P3D');
    });

    test('slack before counts available time across a weekend', () => {
        const state = run(
            [
                {
                    id: 'A',
                    start: { earliest: '2026-12-04T09:00Z' },
                    effort: '8h',
                },
                {
                    id: 'B',
                    start: { earliest: 'A.end' },
                    placement: '+16h',
                    effort: '8h',
                },
            ],
            weekdays,
        );
        expect(durationText(slack(state, 'B').before)).toBe('PT16H');
        const { earliestAllowedStart } = allowedEdgesOf(
            state,
            state.entry('B'),
        );
        expect(earliestAllowedStart.instant.toString()).toBe(
            '2026-12-04T17:00:00Z',
        );
        expect(earliestAllowedStart.limit).toBe(
            state.entry('B').planned[0].start.earliest[0],
        );
    });

    test('a group has no slack and no allowed edges', () => {
        const state = run([
            {
                id: 'G',
                kind: 'group',
                start: { earliest: '2026-12-01' },
                end: { latest: '2026-12-05' },
            },
        ]);
        expect(slack(state, 'G')).toBe(null);
        expect(allowedEdgesOf(state, state.entry('G'))).toBe(null);
    });
});

describe('allowedEdgesOf', () => {
    test('names the limits that set the allowed edges', () => {
        const state = run([
            { id: 'A', start: { earliest: '2026-12-01' }, effort: '1d' },
            {
                id: 'B',
                start: { earliest: ['2026-11-30', 'A.end'] },
                end: { latest: ['2026-12-09', '5d after A.end'] },
                effort: '1d',
            },
        ]);
        const b = state.entry('B');
        const { earliestAllowedStart, latestAllowedEnd } = allowedEdgesOf(
            state,
            b,
        );
        expect(earliestAllowedStart.instant.toString()).toBe(
            '2026-12-02T00:00:00Z',
        );
        expect(earliestAllowedStart.limit).toBe(b.planned[0].start.earliest[1]);
        expect(latestAllowedEnd.instant.toString()).toBe(
            '2026-12-07T00:00:00Z',
        );
        expect(latestAllowedEnd.limit).toBe(b.planned[0].end.latest[1]);
    });

    test('an entry scheduled from its end has no earliest allowed start', () => {
        const state = run([
            { id: 'C', end: { latest: '2026-12-10' }, effort: '1d' },
        ]);
        const { earliestAllowedStart, latestAllowedEnd } = allowedEdgesOf(
            state,
            state.entry('C'),
        );
        expect(earliestAllowedStart).toBe(null);
        expect(latestAllowedEnd.instant.toString()).toBe(
            '2026-12-10T00:00:00Z',
        );
    });
});
