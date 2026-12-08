import { describe, expect, test } from 'vitest';
import {
    offsetBars,
    offsetHint,
    outsideShape,
} from '../../src/render/offsets.js';
import { State } from '../../src/core/state.js';
import { Temporal } from '../../src/time/temporal_utils.js';
import { TimeSet } from '../../src/time/time_set.js';

const at = (iso) => Temporal.Instant.from(iso);
const toX = (instant) => instant.epochMilliseconds / 3_600_000;
const dependency = (overrides = {}) => ({
    ref: 'D',
    edge: 'end',
    side: 'after',
    offset: Temporal.Duration.from('P1D'),
    offsetIn: null,
    ...overrides,
});
const edge = (earliest = [], latest = []) => ({ earliest, latest });
const entryWith = ({
    kind = 'task',
    start = edge(),
    end = edge(),
    from = '2026-03-04T00:00Z',
    to = '2026-03-05T00:00Z',
} = {}) => ({
    id: 'C',
    name: 'Content',
    kind,
    planned: [{ start, end }],
    scheduled: [{ planned: 0, start: at(from), end: at(to) }],
});
const weekdays = TimeSet.weekly(
    Object.fromEntries(
        ['mon', 'tue', 'wed', 'thu', 'fri'].map((d) => [
            d,
            [['00:00', '24:00']],
        ]),
    ),
    'UTC',
);
const state = new State({
    timeZone: 'UTC',
    timeSets: new Map([['workdays', weekdays]]),
});

describe('offsetBars', () => {
    test('an after dependency in the first start earliest spans [start - offset, start]', () => {
        const limit = dependency();
        const entry = entryWith({ start: edge([limit]) });
        expect(offsetBars(entry, state, toX)).toEqual([
            {
                side: 'start',
                list: 'earliest',
                limit,
                x1: toX(at('2026-03-03T00:00Z')),
                x2: toX(at('2026-03-04T00:00Z')),
            },
        ]);
    });

    test('a before dependency in the last end latest spans [end, end + offset]', () => {
        const limit = dependency({ side: 'before', edge: 'start' });
        const entry = entryWith({ end: edge([], [limit]) });
        expect(offsetBars(entry, state, toX)).toEqual([
            {
                side: 'end',
                list: 'latest',
                limit,
                x1: toX(at('2026-03-05T00:00Z')),
                x2: toX(at('2026-03-06T00:00Z')),
            },
        ]);
    });

    test('an offset in a TimeSet spans the calendar time it covers', () => {
        const limit = dependency({ offsetIn: 'workdays' });
        const monday = entryWith({
            start: edge([limit]),
            from: '2026-03-09T00:00Z',
            to: '2026-03-10T00:00Z',
        });
        const [bar] = offsetBars(monday, state, toX);
        expect([bar.x1, bar.x2]).toEqual([
            toX(at('2026-03-06T00:00Z')),
            toX(at('2026-03-09T00:00Z')),
        ]);
        const friday = entryWith({
            end: edge(
                [],
                [
                    dependency({
                        side: 'before',
                        offset: Temporal.Duration.from('P2D'),
                        offsetIn: 'workdays',
                    }),
                ],
            ),
            from: '2026-03-05T00:00Z',
            to: '2026-03-06T00:00Z',
        });
        const [after] = offsetBars(friday, state, toX);
        expect([after.x1, after.x2]).toEqual([
            toX(at('2026-03-06T00:00Z')),
            toX(at('2026-03-10T00:00Z')),
        ]);
    });

    test('several offsets on one edge each get a bar', () => {
        const short = dependency({
            ref: 'A',
            offset: Temporal.Duration.from('PT12H'),
        });
        const long = dependency({ ref: 'B' });
        const entry = entryWith({ start: edge([short, long]) });
        expect(
            offsetBars(entry, state, toX).map(({ limit, x1 }) => [
                limit.ref,
                x1,
            ]),
        ).toEqual([
            ['A', toX(at('2026-03-03T12:00Z'))],
            ['B', toX(at('2026-03-03T00:00Z'))],
        ]);
    });

    test('a milestone has offsets on both sides of its instant', () => {
        const entry = entryWith({
            kind: 'milestone',
            start: edge([dependency({ ref: 'A' })]),
            end: edge([], [dependency({ ref: 'B', side: 'before' })]),
            from: '2026-03-04T00:00Z',
            to: '2026-03-04T00:00Z',
        });
        expect(offsetBars(entry, state, toX).map(({ side }) => side)).toEqual([
            'start',
            'end',
        ]);
    });

    test('a zero offset spans nothing at its edge, so its handle stays', () => {
        const limit = dependency({ offset: Temporal.Duration.from('PT0S') });
        const entry = entryWith({ start: edge([limit]) });
        const start = toX(at('2026-03-04T00:00Z'));
        expect(offsetBars(entry, state, toX)).toEqual([
            { side: 'start', list: 'earliest', limit, x1: start, x2: start },
        ]);
    });

    test('draws none for the other lists and sides, inner edges, groups and unknown TimeSets', () => {
        const before = dependency({ side: 'before' });
        const unknown = dependency({ offsetIn: 'nowhere' });
        const entry = entryWith({
            start: edge([before, unknown], [dependency()]),
            end: edge([dependency()], [dependency()]),
        });
        expect(offsetBars(entry, state, toX)).toEqual([]);

        const inner = entryWith();
        inner.planned.push({ start: edge([dependency()]), end: edge() });
        expect(offsetBars(inner, state, toX)).toEqual([]);

        const group = entryWith({
            kind: 'group',
            start: edge([dependency()]),
        });
        expect(offsetBars(group, state, toX)).toEqual([]);
    });

    test('draws none for an unscheduled entry', () => {
        const entry = entryWith({ start: edge([dependency()]) });
        entry.scheduled = [];
        expect(offsetBars(entry, state, toX)).toEqual([]);
    });
});

describe('outsideShape', () => {
    const box = { x: 100, width: 20 };

    test('ends a start offset at the left of the shape, starts an end offset at its right', () => {
        expect(outsideShape({ side: 'start', x1: 60, x2: 110 }, box)).toEqual({
            x1: 60,
            x2: 100,
        });
        expect(outsideShape({ side: 'end', x1: 110, x2: 160 }, box)).toEqual({
            x1: 120,
            x2: 160,
        });
    });

    test('an offset shorter than the shape shrinks to its edge', () => {
        expect(outsideShape({ side: 'start', x1: 105, x2: 110 }, box)).toEqual({
            x1: 100,
            x2: 100,
        });
    });
});

describe('offsetHint', () => {
    const nameOf = (id) => ({ D: 'Design', L: 'Launch' })[id] ?? id;
    const entry = { name: 'Content', id: 'C' };

    test('names the limit and tells how to change the offset', () => {
        expect(
            offsetHint(entry, 'start', 'earliest', dependency(), 'UTC', nameOf),
        ).toBe(
            'Content starts at least 1d after end of Design. Drag its handle to change the offset.',
        );
        const limit = dependency({ ref: 'L', edge: 'start', side: 'before' });
        expect(offsetHint(entry, 'end', 'latest', limit, 'UTC', nameOf)).toBe(
            'Content ends at least 1d before start of Launch. Drag its handle to change the offset.',
        );
    });

    test('a latest limit after its dependency is at most', () => {
        const limit = dependency({ side: 'after' });
        expect(offsetHint(entry, 'end', 'latest', limit, 'UTC', nameOf)).toBe(
            'Content ends at most 1d after end of Design. Drag its handle to change the offset.',
        );
    });
});
