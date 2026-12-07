import { describe, expect, test } from 'vitest';
import { Planner } from '../../src/core/planner.js';
import { State } from '../../src/core/state.js';
import { schedule } from '../../src/core/scheduler.js';
import { TimeSet } from '../../src/time/time_set.js';
import { formatEntry, parseEntry } from '../../src/spec/index.js';
import { describeLimit } from '../../src/core/limits.js';
import { Temporal } from '../../src/time/temporal_utils.js';

// Before every test date.
const NOW = Temporal.Instant.from('2026-01-01T00:00:00Z');

function setup() {
    const state = new State({ now: NOW });
    state.replaceAll([
        parseEntry(
            { id: 'A', start: { earliest: '2026-03-02' }, effort: '2d' },
            'UTC',
        ).entry,
    ]);
    return { state, planner: new Planner(state) };
}

describe('Planner', () => {
    test('defaults to a one day snap', () => {
        const { planner } = setup();
        expect(
            planner
                .snap(Temporal.Instant.from('2026-03-04T13:00:00Z'))
                .toString(),
        ).toBe('2026-03-05T00:00:00Z');
    });

    test('apply writes planned but does not schedule', () => {
        const { state, planner } = setup();
        const result = planner.apply({
            type: 'move',
            id: 'A',
            from: Temporal.Instant.from('2026-03-04T00:00:00Z'),
        });
        expect(result).toEqual({ granted: true, changed: new Set(['A']) });
        expect(state.entry('A').planned[0].start.earliest[0].toString()).toBe(
            '2026-03-04T00:00:00Z',
        );
        expect(state.entry('A').scheduled).toEqual([]);
    });

    test('zero effort is granted for group and milestone only', () => {
        const { planner } = setup();
        const add = (spec) =>
            planner.apply({
                type: 'add',
                entry: parseEntry(spec, 'UTC').entry,
            });
        expect(
            add({ id: 'M', kind: 'milestone', end: { latest: '2026-03-09' } })
                .granted,
        ).toBe(true);
        expect(
            add({
                id: 'P',
                kind: 'group',
                start: { earliest: 'A.start' },
                end: { latest: 'M.end' },
            }).granted,
        ).toBe(true);
        const task = parseEntry(
            { id: 'T', start: { earliest: '2026-03-02' }, effort: '1d' },
            'UTC',
        ).entry;
        const zero = {
            ...task,
            planned: [{ ...task.planned[0], effort: new Temporal.Duration() }],
        };
        expect(planner.apply({ type: 'add', entry: zero })).toMatchObject({
            granted: false,
            rejection: { code: 'non-positive-effort' },
        });
    });

    test('group and milestone need one PlannedSlot with zero effort', () => {
        const { planner } = setup();
        const milestone = parseEntry(
            { id: 'M', kind: 'milestone', end: { latest: '2026-03-09' } },
            'UTC',
        ).entry;
        const [onlyPlanned] = milestone.planned;
        const bad = [
            [{ ...onlyPlanned, effort: Temporal.Duration.from('PT1H') }],
            [{ ...onlyPlanned, effort: Temporal.Duration.from('-PT1H') }],
            [onlyPlanned, { ...onlyPlanned, id: 'M#1' }],
        ];
        for (const planned of bad) {
            expect(
                planner.apply({
                    type: 'add',
                    entry: { ...milestone, planned },
                }),
            ).toMatchObject({
                granted: false,
                rejection: { code: 'invalid-edit', ids: ['M'] },
            });
        }
    });

    test('update cannot change the id', () => {
        const { state, planner } = setup();
        planner.apply({
            type: 'update',
            id: 'A',
            entry: parseEntry(
                { id: 'Q', start: { earliest: '2026-03-02' }, effort: '1d' },
                'UTC',
            ).entry,
        });
        expect(state.entries.map((e) => e.id)).toEqual(['A']);
    });
});

describe('Planner resize by instants', () => {
    const at = (iso) => Temporal.Instant.from(iso);
    const weekdays = TimeSet.weekly(
        Object.fromEntries(
            ['mon', 'tue', 'wed', 'thu', 'fri'].map((d) => [
                d,
                [['09:00', '17:00']],
            ]),
        ),
        'UTC',
    );
    const planned = (id, effort, earliest) => ({
        id,
        effort: Temporal.Duration.from(effort),
        start: { earliest, latest: [] },
        end: { earliest: [], latest: [] },
    });
    const entry = (id, ...planned) => ({
        id,
        name: id,
        kind: 'task',
        planned,
        scheduled: [],
        progress: 0,
        display: {},
    });
    function resizeSetup() {
        const state = new State({
            now: NOW,
            timeZone: 'UTC',
            availability: weekdays,
        });
        state.replaceAll([
            entry('A', planned('A#0', 'PT8H', [at('2026-12-04T09:00Z')])),
            entry(
                'B',
                planned('B#0', 'PT8H', [at('2026-12-04T09:00Z')]),
                planned('B#1', 'PT8H', [at('2026-12-08T09:00Z')]),
            ),
            entry('N', planned('N#0', 'PT1H', [at('2026-12-04T09:00Z')])),
        ]);
        schedule(state);
        const planner = new Planner(state);
        planner.setSnap(Temporal.Duration.from('PT1H'));
        return { state, planner };
    }
    const efforts = (state, id) =>
        state.entry(id).planned.map((p) => p.effort.toString());

    test('resize-right measures available time', () => {
        const { state, planner } = resizeSetup();
        planner.apply({
            type: 'resize',
            id: 'A',
            end: at('2026-12-07T13:00Z'),
        });
        expect(efforts(state, 'A')).toEqual(['PT12H']);
    });
    test('resize-right dropped on Saturday ends Friday 17:00', () => {
        const { state, planner } = resizeSetup();
        planner.apply({
            type: 'resize',
            id: 'A',
            end: at('2026-12-05T12:00Z'),
        });
        expect(efforts(state, 'A')).toEqual(['PT8H']);
    });
    test('resize-left keeps the end', () => {
        const { state, planner } = resizeSetup();
        planner.apply({
            type: 'resize',
            id: 'A',
            from: at('2026-12-04T13:00Z'),
        });
        expect(efforts(state, 'A')).toEqual(['PT4H']);
        expect(state.entry('A').planned[0].start.earliest[0]).toEqual(
            at('2026-12-04T13:00Z'),
        );
    });
    test('resize with two PlannedSlots changes only the first', () => {
        const { state, planner } = resizeSetup();
        planner.apply({
            type: 'resize',
            id: 'B',
            end: at('2026-12-07T13:00Z'),
        });
        expect(efforts(state, 'B')).toEqual(['PT12H', 'PT8H']);
    });
    test('resize measures to the end of the first PlannedSlot only', () => {
        const { state, planner } = resizeSetup();
        const result = planner.apply({
            type: 'resize',
            id: 'B',
            from: at('2026-12-04T13:00Z'),
        });
        expect(result.granted).toBe(true);
        expect(efforts(state, 'B')).toEqual(['PT4H', 'PT8H']);
    });
    test('zero available time is non-positive-effort', () => {
        const { planner } = resizeSetup();
        expect(
            planner.apply({
                type: 'resize',
                id: 'A',
                end: at('2026-12-04T09:00Z'),
            }).rejection.code,
        ).toBe('non-positive-effort');
    });
    test('from after end is non-positive-effort', () => {
        const { planner } = resizeSetup();
        expect(
            planner.apply({
                type: 'resize',
                id: 'A',
                from: at('2026-12-07T09:00Z'),
            }).rejection.code,
        ).toBe('non-positive-effort');
    });
    test('resize effort is invalid-edit', () => {
        const { planner } = resizeSetup();
        expect(
            planner.apply({
                type: 'resize',
                id: 'A',
                effort: Temporal.Duration.from('PT1H'),
            }).rejection.code,
        ).toBe('invalid-edit');
    });
    test('resize without from or end is invalid-edit', () => {
        const { planner } = resizeSetup();
        expect(planner.apply({ type: 'resize', id: 'A' }).rejection.code).toBe(
            'invalid-edit',
        );
    });
    test('resize end must be an Instant', () => {
        const { planner } = resizeSetup();
        expect(
            planner.apply({ type: 'resize', id: 'A', end: '2026-12-07' })
                .rejection.code,
        ).toBe('invalid-edit');
    });
    test('resize needing a missing default is invalid-edit', () => {
        const { state, planner } = resizeSetup();
        state.availability = TimeSet.never;
        schedule(state);
        expect(
            planner.apply({
                type: 'resize',
                id: 'N',
                end: at('2026-12-07T13:00Z'),
            }).rejection.code,
        ).toBe('invalid-edit');
        expect(
            planner.apply({
                type: 'resize',
                id: 'N',
                from: at('2026-12-07T13:00Z'),
            }).rejection.code,
        ).toBe('invalid-edit');
    });
    test('resize-left keeps an end off the snap grid', () => {
        const state = new State({ now: NOW, timeZone: 'UTC' });
        state.replaceAll([
            entry('A', planned('A#0', 'PT63H', [at('2026-12-02T00:00Z')])),
        ]);
        schedule(state);
        const planner = new Planner(state);
        planner.apply({
            type: 'resize',
            id: 'A',
            from: at('2026-12-03T00:00Z'),
        });
        expect(efforts(state, 'A')).toEqual(['P1DT15H']);
    });
    test('an effort with a calendar unit is invalid-edit', () => {
        const { state, planner } = resizeSetup();
        const bad = entry(
            'Z',
            planned('Z#0', 'P1M', [at('2026-12-04T09:00Z')]),
        );
        expect(planner.apply({ type: 'add', entry: bad }).rejection.code).toBe(
            'invalid-edit',
        );
        expect(
            planner.apply({
                type: 'update',
                id: 'A',
                entry: { ...bad, id: 'A' },
            }).rejection.code,
        ).toBe('invalid-edit');
        expect(state.entry('Z')).toBeUndefined();
    });
});

describe('Planner kinds and gaps', () => {
    const at = (iso) => Temporal.Instant.from(iso);
    const parse = (spec) => parseEntry(spec, 'UTC').entry;
    function kindSetup(...specs) {
        const state = new State({ now: NOW });
        state.replaceAll(specs.map(parse));
        schedule(state);
        return { state, planner: new Planner(state) };
    }
    const move = (id, iso) => ({ type: 'move', id, from: at(iso) });

    test('move of an entry with only a latest end shifts its latest end, adds no earliest start', () => {
        const { state, planner } = kindSetup({
            id: 'C',
            end: { latest: '2026-03-10' },
            effort: '2d',
        });
        expect(planner.apply(move('C', '2026-03-10T00:00Z')).granted).toBe(
            true,
        );
        const [planned] = state.entry('C').planned;
        expect(planned.start.earliest).toEqual([]);
        expect(planned.end.latest.map(String)).toEqual([
            '2026-03-12T00:00:00Z',
        ]);
    });

    test('resize-right of an entry without an earliest start moves its latest end', () => {
        const { state, planner } = kindSetup({
            id: 'C',
            end: { latest: '2026-03-10' },
            effort: '2d',
        });
        expect(
            planner.apply({
                type: 'resize',
                id: 'C',
                end: at('2026-03-12T00:00Z'),
            }).granted,
        ).toBe(true);
        const [planned] = state.entry('C').planned;
        expect(planned.start.earliest).toEqual([]);
        expect(planned.end.latest.map(String)).toEqual([
            '2026-03-12T00:00:00Z',
        ]);
        expect(String(planned.effort)).toBe('P4D');
        schedule(state);
        expect(String(state.entry('C').scheduled[0].start)).toBe(
            '2026-03-08T00:00:00Z',
        );
    });

    test('resize-left of an entry without an earliest start keeps its latest end', () => {
        const { state, planner } = kindSetup({
            id: 'C',
            end: { latest: '2026-03-10' },
            effort: '2d',
        });
        expect(
            planner.apply({
                type: 'resize',
                id: 'C',
                from: at('2026-03-07T00:00Z'),
            }).granted,
        ).toBe(true);
        const [planned] = state.entry('C').planned;
        expect(planned.start.earliest).toEqual([]);
        expect(planned.end.latest.map(String)).toEqual([
            '2026-03-10T00:00:00Z',
        ]);
        expect(String(planned.effort)).toBe('P3D');
    });

    test('move of an unscheduled entry without an earliest start is rejected', () => {
        const state = new State({ now: NOW });
        state.replaceAll([
            parse({ id: 'C', end: { latest: '2026-03-10' }, effort: '2d' }),
        ]);
        const planner = new Planner(state);
        expect(planner.apply(move('C', '2026-03-10T00:00Z'))).toMatchObject({
            granted: false,
            rejection: { code: 'invalid-edit', ids: ['C'] },
        });
    });

    test('milestone move rewrites its latest end, or its earliest start if it has one', () => {
        const { state, planner } = kindSetup(
            { id: 'A', start: { earliest: '2026-03-02' }, effort: '2d' },
            { id: 'M', kind: 'milestone', end: { latest: '2026-03-09' } },
            { id: 'N', kind: 'milestone', start: { earliest: 'A.end' } },
        );
        planner.apply(move('M', '2026-03-12T00:00Z'));
        expect(state.entry('M').planned[0].end.latest.map(String)).toEqual([
            '2026-03-12T00:00:00Z',
        ]);
        expect(state.entry('M').planned[0].start.earliest).toEqual([]);
        expect(planner.apply(move('N', '2026-03-05T00:00Z')).granted).toBe(
            true,
        );
        expect(String(state.entry('N').planned[0].start.earliest[0])).toBe(
            '2026-03-05T00:00:00Z',
        );
        expect(planner.apply(move('N', '2026-03-03T00:00Z'))).toMatchObject({
            granted: false,
            rejection: { code: 'before-anchor' },
        });
    });

    test('milestone resize, group move and resize are invalid-edit', () => {
        const { planner } = kindSetup(
            { id: 'A', start: { earliest: '2026-03-02' }, effort: '2d' },
            { id: 'M', kind: 'milestone', end: { latest: '2026-03-09' } },
            {
                id: 'G',
                kind: 'group',
                start: { earliest: 'A.start' },
                end: { latest: 'M.end' },
            },
        );
        const edits = [
            { type: 'resize', id: 'M', end: at('2026-03-10T00:00Z') },
            move('G', '2026-03-10T00:00Z'),
            { type: 'resize', id: 'G', end: at('2026-03-10T00:00Z') },
        ];
        for (const edit of edits) {
            expect(planner.apply(edit).rejection.code).toBe('invalid-edit');
        }
    });

    test('before-anchor counts the gap', () => {
        const { planner } = kindSetup(
            { id: 'A', start: { earliest: '2026-03-02' }, effort: '2d' },
            { id: 'B', start: { earliest: '1d after A.end' }, effort: '1d' },
        );
        planner.setSnap(Temporal.Duration.from('PT1H'));
        expect(planner.apply(move('B', '2026-03-04T12:00Z'))).toMatchObject({
            granted: false,
            rejection: {
                code: 'before-anchor',
                message: 'B cannot start before 1d after A.end',
                ids: ['B', 'A'],
            },
        });
        expect(planner.apply(move('B', '2026-03-05T00:00Z')).granted).toBe(
            true,
        );
    });

    test('move replaces the fixed earliest start and keeps its anchors', () => {
        const { state, planner } = kindSetup(
            { id: 'A', start: { earliest: '2026-03-02' }, effort: '2d' },
            {
                id: 'B',
                start: { earliest: ['A.end', '2026-03-01', '2026-03-02'] },
                end: { latest: '2026-03-20' },
                effort: '1d',
            },
            { id: 'C', start: { earliest: 'A.end' }, effort: '1d' },
        );
        planner.apply(move('B', '2026-03-10T00:00Z'));
        planner.apply(move('C', '2026-03-10T00:00Z'));
        expect(formatEntry(state.entry('B'), 'UTC').start).toEqual({
            earliest: ['A.end', '2026-03-10'],
        });
        expect(formatEntry(state.entry('B'), 'UTC').end).toEqual({
            latest: '2026-03-20',
        });
        expect(formatEntry(state.entry('C'), 'UTC').start).toEqual({
            earliest: ['2026-03-10', 'A.end'],
        });
    });

    describe('an entry scheduled from its earliest end', () => {
        const E = { id: 'E', end: { earliest: '2026-03-04' }, effort: '2d' };
        const formatted = (state) => formatEntry(state.entry('E'), 'UTC');

        test('move rewrites its earliest end', () => {
            const { state, planner } = kindSetup(E);
            expect(planner.apply(move('E', '2026-03-10T00:00Z')).granted).toBe(
                true,
            );
            expect(formatted(state).start).toBeUndefined();
            expect(formatted(state).end).toEqual({ earliest: '2026-03-12' });
        });

        test('an end resize moves its earliest end and the end', () => {
            const { state, planner } = kindSetup(E);
            planner.apply({
                type: 'resize',
                id: 'E',
                end: at('2026-03-06T00:00Z'),
            });
            expect(formatted(state)).toMatchObject({
                effort: '4d',
                end: { earliest: '2026-03-06' },
            });
            schedule(state);
            expect(String(state.entry('E').scheduled[0].end)).toBe(
                '2026-03-06T00:00:00Z',
            );
        });

        test('a start resize changes only the effort', () => {
            const { state, planner } = kindSetup(E);
            planner.apply({
                type: 'resize',
                id: 'E',
                from: at('2026-03-01T00:00Z'),
            });
            expect(formatted(state).start).toBeUndefined();
            expect(formatted(state)).toMatchObject({
                effort: '3d',
                end: { earliest: '2026-03-04' },
            });
            schedule(state);
            expect(String(state.entry('E').scheduled[0].start)).toBe(
                '2026-03-01T00:00:00Z',
            );
        });

        test('move keeps a locked end', () => {
            const { state, planner } = kindSetup({
                ...E,
                end: { at: '2026-03-04' },
            });
            planner.apply(move('E', '2026-03-10T00:00Z'));
            expect(formatted(state).end).toEqual({ at: '2026-03-12' });
        });
    });

    test('move of an entry scheduled from its latest end rewrites the last PlannedSlot', () => {
        const { state, planner } = kindSetup({
            id: 'P',
            planned: [
                { effort: '1d', end: { latest: '2026-03-20' } },
                { effort: '1d', end: { latest: '2026-03-10' } },
            ],
        });
        planner.apply(move('P', '2026-03-02T00:00Z'));
        const [first, last] = formatEntry(state.entry('P'), 'UTC').planned;
        expect(first.end).toEqual({ latest: '2026-03-20' });
        expect(last.end).toEqual({ latest: '2026-03-04' });
    });

    test('move and resize keep a locked start', () => {
        const { state, planner } = kindSetup({
            id: 'L',
            start: { at: '2026-03-02' },
            effort: '2d',
        });
        planner.apply(move('L', '2026-03-05T00:00Z'));
        expect(formatEntry(state.entry('L'), 'UTC').start).toEqual({
            at: '2026-03-05',
        });
        schedule(state);
        planner.apply({
            type: 'resize',
            id: 'L',
            from: at('2026-03-04T00:00Z'),
        });
        const entry = formatEntry(state.entry('L'), 'UTC');
        expect(entry.start).toEqual({ at: '2026-03-04' });
        expect(entry.effort).toBe('3d');
    });

    test('remove drops anchors to the entry from all four lists', () => {
        const { state, planner } = kindSetup(
            { id: 'A', start: { earliest: '2026-03-02' }, effort: '2d' },
            {
                id: 'B',
                start: {
                    earliest: ['2026-03-01', 'A.end'],
                    latest: ['A.end', '2026-03-09'],
                },
                end: {
                    earliest: ['A.start', '2026-03-02'],
                    latest: ['1d before A.start', '2026-03-10'],
                },
                effort: '1d',
            },
        );
        expect(planner.apply({ type: 'remove', id: 'A' }).changed).toEqual(
            new Set(['A', 'B']),
        );
        expect(formatEntry(state.entry('B'), 'UTC')).toMatchObject({
            start: { earliest: '2026-03-01', latest: '2026-03-09' },
            end: { earliest: '2026-03-02', latest: '2026-03-10' },
        });
    });

    test('remove drops the anchor with a gap and keeps other limits', () => {
        const { state, planner } = kindSetup(
            { id: 'A', start: { earliest: '2026-03-02' }, effort: '2d' },
            {
                id: 'B',
                start: { earliest: ['2026-03-01', '2d after A.end'] },
                effort: '1d',
            },
        );
        planner.apply({ type: 'remove', id: 'A' });
        expect(state.entry('B').planned[0].start.earliest.map(String)).toEqual([
            '2026-03-01T00:00:00Z',
        ]);
    });
});

describe('Planner clamp', () => {
    const at = (iso) => Temporal.Instant.from(iso);
    const iso = (instant) => instant.toString();
    function clampSetup(...specs) {
        const state = new State({ now: NOW });
        state.replaceAll(specs.map((spec) => parseEntry(spec, 'UTC').entry));
        schedule(state);
        return { state, planner: new Planner(state) };
    }
    const A = { id: 'A', start: { earliest: '2026-03-02' }, effort: '3d' };
    const B = { id: 'B', start: { earliest: '1d after A.end' }, effort: '1d' };
    const moveB = { type: 'move', id: 'B', from: at('2026-03-02T00:00Z') };
    const causeOf = ({ cause }) => ({
        instant: iso(cause.instant),
        limit: describeLimit(cause.limit, 'UTC'),
    });

    test('raises a move to the start.earliest anchor, its cause', () => {
        const { state, planner } = clampSetup(A, B);
        const clamped = planner.clamp(moveB);
        expect(iso(clamped.edit.from)).toBe('2026-03-06T00:00:00Z');
        expect(clamped.cause.limit).toBe(
            state.entry('B').planned[0].start.earliest[0],
        );
        expect(causeOf(clamped)).toEqual({
            instant: '2026-03-06T00:00:00Z',
            limit: '1d after A.end',
        });
        expect(planner.apply(clamped.edit).granted).toBe(true);
    });

    test('stops at the latest of the start.earliest anchors', () => {
        const { planner } = clampSetup(
            A,
            { id: 'C', start: { earliest: '2026-03-02' }, effort: '1d' },
            {
                id: 'B',
                start: { earliest: ['C.end', '2026-03-01', '1d after A.end'] },
                effort: '1d',
            },
        );
        expect(causeOf(planner.clamp(moveB))).toEqual({
            instant: '2026-03-06T00:00:00Z',
            limit: '1d after A.end',
        });
    });

    test('does not stop at now', () => {
        const state = new State({ now: at('2026-03-08T00:00Z') });
        state.replaceAll(
            [
                A,
                B,
                { id: 'C', end: { latest: '2026-03-20' }, effort: '2d' },
            ].map((spec) => parseEntry(spec, 'UTC').entry),
        );
        schedule(state);
        const planner = new Planner(state);
        const beforeNow = { ...moveB, from: at('2026-03-07T00:00Z') };
        expect(planner.clamp(beforeNow)).toEqual({
            edit: beforeNow,
            cause: null,
        });
        const moveC = { type: 'move', id: 'C', from: at('2026-03-02T00:00Z') };
        expect(planner.clamp(moveC)).toEqual({ edit: moveC, cause: null });
    });

    test('an anchor between snap steps clamps to the next step', () => {
        const { planner } = clampSetup(A, {
            ...B,
            start: { earliest: '10h after A.end' },
        });
        const clamped = planner.clamp(moveB);
        expect(iso(clamped.edit.from)).toBe('2026-03-06T00:00:00Z');
        expect(causeOf(clamped)).toEqual({
            instant: '2026-03-05T10:00:00Z',
            limit: '10h after A.end',
        });
    });

    test('a resize start is raised to the anchor', () => {
        const { planner } = clampSetup(A, { ...B, effort: '3d' });
        const clamped = planner.clamp({
            type: 'resize',
            id: 'B',
            from: at('2026-03-03T00:00Z'),
        });
        expect(iso(clamped.edit.from)).toBe('2026-03-06T00:00:00Z');
        expect(causeOf(clamped).limit).toBe('1d after A.end');
    });

    test('a resize keeps at least one snap step', () => {
        const { planner } = clampSetup(A);
        const toEnd = planner.clamp({
            type: 'resize',
            id: 'A',
            end: at('2026-03-01T00:00Z'),
        });
        expect(iso(toEnd.edit.end)).toBe('2026-03-03T00:00:00Z');
        expect(toEnd.cause).toBeNull();
        const toStart = planner.clamp({
            type: 'resize',
            id: 'A',
            from: at('2026-03-09T00:00Z'),
        });
        expect(iso(toStart.edit.from)).toBe('2026-03-04T00:00:00Z');
        expect(planner.apply(toStart.edit).granted).toBe(true);
    });

    test('rejections that cannot be clamped pass through', () => {
        const { state, planner } = clampSetup(A);
        expect(
            planner.clamp({ type: 'move', id: 'X', from: NOW }),
        ).toMatchObject({
            granted: false,
            rejection: { code: 'unknown-entry' },
        });
        expect(planner.clamp({ type: 'move', id: 'A' })).toMatchObject({
            granted: false,
            rejection: { code: 'invalid-edit' },
        });
        expect(planner.clamp(null).granted).toBe(false);
        const progress = { type: 'progress', id: 'A', progress: 75 };
        expect(planner.clamp(progress)).toEqual({
            edit: progress,
            cause: null,
        });
        expect(state.entry('A').progress).toBe(0);
    });
});
