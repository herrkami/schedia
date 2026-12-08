import { describe, expect, test } from 'vitest';
import { Planner } from '../../src/core/planner.js';
import { State } from '../../src/core/state.js';
import { schedule } from '../../src/core/scheduler.js';
import { TimeSet } from '../../src/time/time_set.js';
import { formatEntry, parseEntry } from '../../src/spec/index.js';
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
        schedule(state);
        const result = planner.apply({
            type: 'move',
            id: 'A',
            from: Temporal.Instant.from('2026-03-04T00:00:00Z'),
        });
        expect(result).toEqual({ granted: true, changed: new Set(['A']) });
        expect(formatEntry(state.entry('A'), 'UTC').placement).toBe('+2d');
        expect(state.entry('A').scheduled[0].start.toString()).toBe(
            '2026-03-02T00:00:00Z',
        );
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
            at('2026-12-04T09:00Z'),
        );
        expect(state.entry('A').placement).toEqual({
            sign: 1,
            duration: Temporal.Duration.from('PT4H'),
        });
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

describe('Planner kinds and offsets', () => {
    const at = (iso) => Temporal.Instant.from(iso);
    const parse = (spec) => parseEntry(spec, 'UTC').entry;
    function kindSetup(...specs) {
        const state = new State({ now: NOW });
        state.replaceAll(specs.map(parse));
        schedule(state);
        return { state, planner: new Planner(state) };
    }
    const move = (id, iso) => ({ type: 'move', id, from: at(iso) });

    test('move of an entry with only a latest end writes a - placement, adds no earliest start', () => {
        const { state, planner } = kindSetup({
            id: 'C',
            end: { latest: '2026-03-10' },
            effort: '2d',
        });
        expect(planner.apply(move('C', '2026-03-05T00:00Z')).granted).toBe(
            true,
        );
        expect(formatEntry(state.entry('C'), 'UTC')).toMatchObject({
            end: { latest: '2026-03-10' },
            placement: '-3d',
        });
        expect(state.entry('C').planned[0].start.earliest).toEqual([]);
    });

    test('resize-right of an entry without an earliest start writes a - placement', () => {
        const { state, planner } = kindSetup({
            id: 'C',
            end: { latest: '2026-03-10' },
            effort: '2d',
        });
        expect(
            planner.apply({
                type: 'resize',
                id: 'C',
                end: at('2026-03-09T00:00Z'),
            }).granted,
        ).toBe(true);
        expect(formatEntry(state.entry('C'), 'UTC')).toMatchObject({
            end: { latest: '2026-03-10' },
            effort: '1d',
            placement: '-1d',
        });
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

    test('milestone move writes a - placement, or a + one if it has an earliest start', () => {
        const { state, planner } = kindSetup(
            { id: 'A', start: { earliest: '2026-03-02' }, effort: '2d' },
            { id: 'M', kind: 'milestone', end: { latest: '2026-03-09' } },
            { id: 'N', kind: 'milestone', start: { earliest: 'A.end' } },
        );
        planner.apply(move('M', '2026-03-07T00:00Z'));
        expect(formatEntry(state.entry('M'), 'UTC')).toMatchObject({
            end: { latest: '2026-03-09' },
            placement: '-2d',
        });
        expect(planner.apply(move('N', '2026-03-05T00:00Z')).granted).toBe(
            true,
        );
        expect(formatEntry(state.entry('N'), 'UTC')).toMatchObject({
            start: { earliest: 'A.end' },
            placement: '+1d',
        });
        expect(planner.apply(move('N', '2026-03-03T00:00Z'))).toMatchObject({
            granted: false,
            rejection: { code: 'outside-slack' },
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

    test('outside-slack counts the offset', () => {
        const { planner } = kindSetup(
            { id: 'A', start: { earliest: '2026-03-02' }, effort: '2d' },
            { id: 'B', start: { earliest: '1d after A.end' }, effort: '1d' },
        );
        planner.setSnap(Temporal.Duration.from('PT1H'));
        expect(planner.apply(move('B', '2026-03-04T12:00Z'))).toMatchObject({
            granted: false,
            rejection: {
                code: 'outside-slack',
                message:
                    'B cannot move past where its slack ends (1d after A.end)',
                ids: ['B', 'A'],
            },
        });
        expect(planner.apply(move('B', '2026-03-05T00:00Z')).granted).toBe(
            true,
        );
    });

    test('move keeps the fixed limits and the dependencies', () => {
        const { state, planner } = kindSetup(
            { id: 'A', start: { earliest: '2026-03-02' }, effort: '2d' },
            {
                id: 'B',
                start: { earliest: ['A.end', '2026-03-01', '2026-03-02'] },
                end: { latest: '2026-03-20' },
                effort: '1d',
            },
        );
        planner.apply(move('B', '2026-03-10T00:00Z'));
        expect(formatEntry(state.entry('B'), 'UTC')).toMatchObject({
            start: { earliest: ['A.end', '2026-03-01', '2026-03-02'] },
            end: { latest: '2026-03-20' },
            placement: '+6d',
        });
    });

    describe('an entry scheduled from its earliest end', () => {
        const E = { id: 'E', end: { earliest: '2026-03-04' }, effort: '2d' };
        const formatted = (state) => formatEntry(state.entry('E'), 'UTC');

        test('move counts a + placement from its earliest end', () => {
            const { state, planner } = kindSetup(E);
            expect(planner.apply(move('E', '2026-03-10T00:00Z')).granted).toBe(
                true,
            );
            expect(formatted(state).start).toBeUndefined();
            expect(formatted(state)).toMatchObject({
                end: { earliest: '2026-03-04' },
                placement: '+8d',
            });
        });

        test('an end resize keeps the start through the placement', () => {
            const { state, planner } = kindSetup(E);
            planner.apply({
                type: 'resize',
                id: 'E',
                end: at('2026-03-06T00:00Z'),
            });
            expect(formatted(state)).toMatchObject({
                effort: '4d',
                end: { earliest: '2026-03-04' },
                placement: '+2d',
            });
            schedule(state);
            expect(state.entry('E').scheduled[0]).toMatchObject({
                start: at('2026-03-02T00:00Z'),
                end: at('2026-03-06T00:00Z'),
            });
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

        test('a locked end cannot move earlier', () => {
            const { state, planner } = kindSetup({
                ...E,
                end: { at: '2026-03-04' },
            });
            expect(
                planner.apply(move('E', '2026-03-01T00:00Z')).rejection.code,
            ).toBe('outside-slack');
            expect(formatted(state).end).toEqual({ at: '2026-03-04' });
        });
    });

    test('move of an entry scheduled from its latest end counts from the last PlannedSlot', () => {
        const { state, planner } = kindSetup({
            id: 'P',
            planned: [
                { effort: '1d', end: { latest: '2026-03-20' } },
                { effort: '1d', end: { latest: '2026-03-10' } },
            ],
        });
        planner.apply(move('P', '2026-03-02T00:00Z'));
        const formattedP = formatEntry(state.entry('P'), 'UTC');
        expect(formattedP.placement).toBe('-6d');
        const [first, last] = formattedP.planned;
        expect(first.end).toEqual({ latest: '2026-03-20' });
        expect(last.end).toEqual({ latest: '2026-03-10' });
    });

    test('a locked start cannot move or start earlier', () => {
        const { state, planner } = kindSetup({
            id: 'L',
            start: { at: '2026-03-02' },
            effort: '2d',
        });
        const before = formatEntry(state.entry('L'), 'UTC');
        expect(
            planner.apply(move('L', '2026-03-01T00:00Z')).rejection.code,
        ).toBe('outside-slack');
        expect(
            planner.apply({
                type: 'resize',
                id: 'L',
                from: at('2026-03-01T00:00Z'),
            }).rejection.code,
        ).toBe('outside-slack');
        expect(formatEntry(state.entry('L'), 'UTC')).toEqual(before);
    });

    test('remove drops dependencies to the entry from all four lists', () => {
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

    test('remove drops the dependency with an offset and keeps other limits', () => {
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
    test('leaves a move before the dependency to apply', () => {
        const { planner } = clampSetup(A, B);
        expect(planner.clamp(moveB)).toEqual({ edit: moveB });
        expect(planner.apply(moveB)).toMatchObject({
            granted: false,
            rejection: {
                code: 'outside-slack',
                message:
                    'B cannot move past where its slack ends (1d after A.end)',
                ids: ['B', 'A'],
            },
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
        expect(planner.clamp(beforeNow)).toEqual({ edit: beforeNow });
        const moveC = { type: 'move', id: 'C', from: at('2026-03-02T00:00Z') };
        expect(planner.clamp(moveC)).toEqual({ edit: moveC });
    });

    test('a resize keeps at least one snap step', () => {
        const { planner } = clampSetup(A);
        const toEnd = planner.clamp({
            type: 'resize',
            id: 'A',
            end: at('2026-03-01T00:00Z'),
        });
        expect(iso(toEnd.edit.end)).toBe('2026-03-03T00:00:00Z');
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
        expect(planner.clamp(progress)).toEqual({ edit: progress });
        expect(state.entry('A').progress).toBe(0);
    });
});

describe('Planner move writes a placement', () => {
    const at = (iso) => Temporal.Instant.from(iso);
    const iso = (instant) => instant.toString();
    const weekdays = TimeSet.weekly(
        Object.fromEntries(
            ['mon', 'tue', 'wed', 'thu', 'fri'].map((day) => [
                day,
                [['00:00', '24:00']],
            ]),
        ),
        'UTC',
    );
    function scheduledSetup(specs, availability) {
        const state = new State({ now: NOW });
        if (availability) state.availability = availability;
        state.replaceAll(specs.map((spec) => parseEntry(spec, 'UTC').entry));
        schedule(state);
        return { state, planner: new Planner(state) };
    }
    const A = { id: 'A', start: { earliest: '2026-03-02' }, effort: '3d' };
    const B = { id: 'B', start: { earliest: 'A.end' }, effort: '1d' };
    const move = (id, day) => ({
        type: 'move',
        id,
        from: at(`2026-03-${day}T00:00Z`),
    });
    const formatted = (state, id) => formatEntry(state.entry(id), 'UTC');

    test('a move of B by 2d writes +2d and keeps its dependency', () => {
        const { state, planner } = scheduledSetup([A, B]);
        expect(planner.apply(move('B', '07')).granted).toBe(true);
        expect(state.entry('B').placement).toEqual({
            sign: 1,
            duration: Temporal.Duration.from('P2D'),
        });
        expect(formatted(state, 'B')).toMatchObject({
            start: { earliest: 'A.end' },
            placement: '+2d',
        });
        expect(state.entry('B').planned[0].start.earliest).toHaveLength(1);
        schedule(state);
        expect(iso(state.entry('B').scheduled[0].start)).toBe(
            '2026-03-07T00:00:00Z',
        );
    });

    test("a move back to A's end clears the placement", () => {
        const { state, planner } = scheduledSetup([
            A,
            { ...B, placement: '+2d' },
        ]);
        expect(planner.apply(move('B', '05')).granted).toBe(true);
        expect(state.entry('B').placement).toBe(null);
        expect(formatted(state, 'B').placement).toBeUndefined();
    });

    test("a move before A's end is outside-slack and names A.end", () => {
        const { state, planner } = scheduledSetup([A, B]);
        const before = formatted(state, 'B');
        expect(planner.apply(move('B', '04'))).toEqual({
            granted: false,
            rejection: {
                code: 'outside-slack',
                message: 'B cannot move past where its slack ends (A.end)',
                ids: ['B', 'A'],
                instant: at('2026-03-05T00:00Z'),
                limit: state.entry('B').planned[0].start.earliest[0],
            },
        });
        expect(formatted(state, 'B')).toEqual(before);
    });

    test('a placement counts available time across a weekend', () => {
        // A ends Thursday 03-05; Monday 03-09 is 2d of weekdays later.
        const { state, planner } = scheduledSetup([A, B], weekdays);
        planner.apply(move('B', '09'));
        expect(formatted(state, 'B').placement).toBe('+2d');
    });

    test('a milestone counts elapsed time', () => {
        const { state, planner } = scheduledSetup([
            A,
            { id: 'M', kind: 'milestone', start: { earliest: 'A.end' } },
        ]);
        planner.setSnap(Temporal.Duration.from('PT1H'));
        planner.apply({
            type: 'move',
            id: 'M',
            from: at('2026-03-06T12:00Z'),
        });
        expect(formatted(state, 'M').placement).toBe('+1d 12h');
    });

    test('an entry scheduled from its end gets a - placement and keeps its available time across a weekend', () => {
        const { state, planner } = scheduledSetup(
            [{ id: 'C', end: { latest: '2026-03-20' }, effort: '2d' }],
            weekdays,
        );
        // Friday 03-13: two weekdays end on Tuesday 03-17.
        planner.apply(move('C', '13'));
        expect(formatted(state, 'C')).toMatchObject({
            end: { latest: '2026-03-20' },
            placement: '-3d',
        });
        schedule(state);
        expect(
            state
                .entry('C')
                .scheduled.map(({ start, end }) => [iso(start), iso(end)]),
        ).toEqual([
            ['2026-03-13T00:00:00Z', '2026-03-14T00:00:00Z'],
            ['2026-03-16T00:00:00Z', '2026-03-17T00:00:00Z'],
        ]);
    });

    test('a move past the latest allowed end set by another entry names no limit', () => {
        const { state, planner } = scheduledSetup([
            { id: 'C', end: { latest: '2026-03-20' }, effort: '2d' },
            {
                id: 'X',
                start: { earliest: 'C.end' },
                end: { latest: '2026-03-10' },
                effort: '2d',
            },
        ]);
        expect(iso(state.entry('C').scheduled[0].end)).toBe(
            '2026-03-08T00:00:00Z',
        );
        expect(planner.apply(move('C', '08'))).toEqual({
            granted: false,
            rejection: {
                code: 'outside-slack',
                message: 'C cannot move past where its slack ends',
                ids: ['C'],
                instant: at('2026-03-08T00:00Z'),
                limit: null,
            },
        });
    });

    test('a resize end keeps the placement and writes no fixed start', () => {
        const { state, planner } = scheduledSetup([
            A,
            { ...B, placement: '+2d' },
        ]);
        expect(
            planner.apply({
                type: 'resize',
                id: 'B',
                end: at('2026-03-10T00:00Z'),
            }).granted,
        ).toBe(true);
        expect(formatted(state, 'B')).toMatchObject({
            start: { earliest: 'A.end' },
            placement: '+2d',
            effort: '3d',
        });
        expect(state.entry('B').planned[0].start.earliest).toHaveLength(1);
    });

    test('a resize start writes the placement with the effort', () => {
        const { state, planner } = scheduledSetup([
            A,
            { ...B, effort: '3d', placement: '+2d' },
        ]);
        planner.apply({
            type: 'resize',
            id: 'B',
            from: at('2026-03-06T00:00Z'),
        });
        expect(formatted(state, 'B')).toMatchObject({
            start: { earliest: 'A.end' },
            placement: '+1d',
            effort: '4d',
        });
    });

    test('a fixed earliest start cannot be moved earlier', () => {
        const { state, planner } = scheduledSetup([A]);
        expect(planner.apply(move('A', '01'))).toEqual({
            granted: false,
            rejection: {
                code: 'outside-slack',
                message: 'A cannot move past where its slack ends (2026-03-02)',
                ids: ['A'],
                instant: at('2026-03-02T00:00Z'),
                limit: state.entry('A').planned[0].start.earliest[0],
            },
        });
    });

    test('an entry without limits gets a fixed earliest start and no placement', () => {
        const state = new State({ now: NOW });
        // The spec refuses an entry without limits; the Planner may hold one.
        const parsed = parseEntry(
            { id: 'F', start: { earliest: '2026-03-02' }, effort: '1d' },
            'UTC',
        ).entry;
        const noLimits = { earliest: [], latest: [] };
        state.replaceAll([
            {
                ...parsed,
                planned: [{ ...parsed.planned[0], start: noLimits }],
                placement: { sign: 1, duration: Temporal.Duration.from('P1D') },
            },
        ]);
        schedule(state);
        expect(new Planner(state).apply(move('F', '05')).granted).toBe(true);
        expect(formatted(state, 'F')).toMatchObject({
            start: { earliest: '2026-03-05' },
        });
        expect(state.entry('F').placement).toBe(null);
    });

    test('an unscheduled entry with limits is invalid-edit', () => {
        const state = new State({ now: NOW });
        state.replaceAll([parseEntry(A, 'UTC').entry]);
        expect(new Planner(state).apply(move('A', '05'))).toMatchObject({
            granted: false,
            rejection: {
                code: 'invalid-edit',
                message: 'invalid edit: A has an unresolved limit',
            },
        });
        expect(formatted(state, 'A').start).toEqual({ earliest: '2026-03-02' });
    });

    test('an entry whose dependency does not resolve is invalid-edit and keeps its limits', () => {
        const parsed = parseEntry(
            { ...B, start: { earliest: '1d after A.end' } },
            'UTC',
        ).entry;
        const [planned] = parsed.planned;
        const unresolved = {
            ...parsed,
            planned: [
                {
                    ...planned,
                    start: {
                        ...planned.start,
                        earliest: [
                            { ...planned.start.earliest[0], offsetIn: 'lab' },
                        ],
                    },
                },
            ],
        };
        const state = new State({ now: NOW });
        state.replaceAll([parseEntry(A, 'UTC').entry, unresolved]);
        schedule(state);
        const planner = new Planner(state);
        expect(planner.apply(move('B', '09')).rejection.code).toBe(
            'invalid-edit',
        );
        expect(
            planner.apply({
                type: 'resize',
                id: 'B',
                from: at('2026-03-09T00:00Z'),
                end: at('2026-03-11T00:00Z'),
            }).rejection.code,
        ).toBe('invalid-edit');
        expect(state.entry('B')).toBe(unresolved);
    });

    test('a move later past its own latest end is outside-slack naming it', () => {
        const { state, planner } = scheduledSetup([
            { id: 'C', end: { latest: '2026-03-10' }, effort: '2d' },
        ]);
        expect(planner.apply(move('C', '09'))).toEqual({
            granted: false,
            rejection: {
                code: 'outside-slack',
                message: 'C cannot move past where its slack ends (2026-03-10)',
                ids: ['C'],
                instant: at('2026-03-10T00:00Z'),
                limit: state.entry('C').planned[0].end.latest[0],
            },
        });
    });

    test('a move with no available time to keep the span is rejected', () => {
        const { planner } = scheduledSetup(
            [{ id: 'C', end: { latest: '2026-03-10' }, effort: '2d' }],
            TimeSet.of([[at('2026-03-01T00:00Z'), at('2026-03-12T00:00Z')]]),
        );
        expect(planner.apply(move('C', '11'))).toMatchObject({
            granted: false,
            rejection: { code: 'no-available-time', ids: ['C'] },
        });
    });

    test('a resize of the first end of an entry scheduled from its end keeps the last end', () => {
        const { state, planner } = scheduledSetup([
            {
                id: 'P',
                planned: [
                    { effort: '1d', end: { latest: '2026-03-20' } },
                    { effort: '3d', end: { latest: '2026-03-10' } },
                ],
            },
        ]);
        expect(
            state
                .entry('P')
                .scheduled.map(({ start, end }) => [iso(start), iso(end)]),
        ).toEqual([
            ['2026-03-06T00:00:00Z', '2026-03-07T00:00:00Z'],
            ['2026-03-07T00:00:00Z', '2026-03-10T00:00:00Z'],
        ]);
        expect(
            planner.apply({
                type: 'resize',
                id: 'P',
                end: at('2026-03-08T00:00Z'),
            }).granted,
        ).toBe(true);
        expect(state.entry('P').placement).toBe(null);
        schedule(state);
        expect(iso(state.entry('P').scheduled.at(-1).end)).toBe(
            '2026-03-10T00:00:00Z',
        );
    });

    describe("with move_writes 'offset'", () => {
        const offsetSetup = (specs, timeSets, availability) => {
            const state = new State({ now: NOW });
            if (timeSets) state.timeSets = timeSets;
            if (availability) state.availability = availability;
            state.replaceAll(
                specs.map((spec) => parseEntry(spec, 'UTC').entry),
            );
            schedule(state);
            const planner = new Planner(state);
            planner.setMoveWrites('offset');
            return { state, planner };
        };
        const WITH_OFFSET = { ...B, start: { earliest: '1d after A.end' } };

        test('a 2d move grows 1d after A.end to 3d and keeps the placement', () => {
            const { state, planner } = offsetSetup([
                A,
                { ...WITH_OFFSET, placement: '+1d' },
            ]);
            expect(planner.apply(move('B', '09')).granted).toBe(true);
            expect(formatted(state, 'B')).toMatchObject({
                start: { earliest: '3d after A.end' },
                placement: '+1d',
            });
            schedule(state);
            expect(iso(state.entry('B').scheduled[0].start)).toBe(
                '2026-03-09T00:00:00Z',
            );
        });

        test('a move toward A shrinks the offset to zero, then is outside-slack', () => {
            const { state, planner } = offsetSetup([A, WITH_OFFSET]);
            expect(planner.apply(move('B', '05')).granted).toBe(true);
            expect(formatted(state, 'B').start).toEqual({ earliest: 'A.end' });
            schedule(state);
            expect(planner.apply(move('B', '04'))).toEqual({
                granted: false,
                rejection: {
                    code: 'outside-slack',
                    message: 'B cannot move past where its slack ends (A.end)',
                    ids: ['B', 'A'],
                    instant: at('2026-03-05T00:00Z'),
                    limit: state.entry('B').planned[0].start.earliest[0],
                },
            });
        });

        test('a move past zero offset names the dependency and where its offset is zero', () => {
            const { state, planner } = offsetSetup([A, WITH_OFFSET]);
            const dependency = state.entry('B').planned[0].start.earliest[0];
            expect(planner.apply(move('B', '04')).rejection).toMatchObject({
                code: 'outside-slack',
                instant: at('2026-03-05T00:00Z'),
                limit: dependency,
            });
            expect(state.entry('B').planned[0].start.earliest[0]).toBe(
                dependency,
            );
        });

        test('an offset in office grows by the office time moved', () => {
            const { state, planner } = offsetSetup(
                [
                    A,
                    {
                        ...B,
                        start: {
                            earliest: {
                                after: 'A.end',
                                offset: { duration: '1d', in: 'office' },
                            },
                        },
                    },
                ],
                new Map([['office', weekdays]]),
            );
            // A ends Thursday 03-05; Friday 03-06 to Tuesday 03-10 holds
            // two office days.
            expect(iso(state.entry('B').scheduled[0].start)).toBe(
                '2026-03-06T00:00:00Z',
            );
            planner.apply(move('B', '10'));
            expect(formatted(state, 'B').start).toEqual({
                earliest: {
                    after: 'A.end',
                    offset: { duration: '3d', in: 'office' },
                },
            });
            schedule(state);
            expect(iso(state.entry('B').scheduled[0].start)).toBe(
                '2026-03-10T00:00:00Z',
            );
        });

        test('an own time setting the earliest allowed start writes the placement', () => {
            const { state, planner } = offsetSetup([
                A,
                {
                    ...B,
                    start: { earliest: ['1d after A.end', '2026-03-10'] },
                },
            ]);
            planner.apply(move('B', '12'));
            expect(formatted(state, 'B')).toMatchObject({
                start: { earliest: ['1d after A.end', '2026-03-10'] },
                placement: '+2d',
            });
        });

        test('an entry scheduled from its end grows 1d before L.start when moved earlier', () => {
            const { state, planner } = offsetSetup([
                { id: 'L', start: { earliest: '2026-03-20' }, effort: '1d' },
                {
                    id: 'C',
                    end: { latest: '1d before L.start' },
                    effort: '2d',
                },
            ]);
            expect(iso(state.entry('C').scheduled[0].start)).toBe(
                '2026-03-17T00:00:00Z',
            );
            expect(planner.apply(move('C', '15')).granted).toBe(true);
            expect(formatted(state, 'C')).toMatchObject({
                end: { latest: '3d before L.start' },
            });
            expect(state.entry('C').placement).toBeFalsy();
            schedule(state);
            expect(iso(state.entry('C').scheduled[0].start)).toBe(
                '2026-03-15T00:00:00Z',
            );
        });

        test('an entry scheduled from its end with a placement lands where moved across a weekend', () => {
            // L starts Friday 03-20; C ends at 03-19 with -1d: Tue 03-17.
            const { state, planner } = offsetSetup(
                [
                    {
                        id: 'L',
                        start: { earliest: '2026-03-20' },
                        effort: '1d',
                    },
                    {
                        id: 'C',
                        end: { latest: '1d before L.start' },
                        placement: '-1d',
                        effort: '1d',
                    },
                ],
                undefined,
                weekdays,
            );
            expect(iso(state.entry('C').scheduled[0].start)).toBe(
                '2026-03-17T00:00:00Z',
            );
            // Friday 03-13 ends Saturday; -1d puts the latest end at Tuesday.
            expect(planner.apply(move('C', '13')).granted).toBe(true);
            expect(formatted(state, 'C')).toMatchObject({
                end: { latest: '3d before L.start' },
                placement: '-1d',
            });
            schedule(state);
            expect(iso(state.entry('C').scheduled[0].start)).toBe(
                '2026-03-13T00:00:00Z',
            );
        });

        test('a dependency on the end lands the move where asked across a weekend', () => {
            const { state, planner } = offsetSetup(
                [
                    A,
                    {
                        id: 'E',
                        end: { earliest: '1d after A.end' },
                        effort: '2d',
                    },
                ],
                undefined,
                weekdays,
            );
            // A ends Thursday 03-05; E runs Wednesday to Friday 03-06.
            expect(iso(state.entry('E').scheduled[0].start)).toBe(
                '2026-03-04T00:00:00Z',
            );
            expect(planner.apply(move('E', '06')).granted).toBe(true);
            expect(formatted(state, 'E').end).toEqual({
                earliest: '5d after A.end',
            });
            schedule(state);
            expect(iso(state.entry('E').scheduled[0].start)).toBe(
                '2026-03-06T00:00:00Z',
            );
        });

        test('a kept placement lands the move where asked across a weekend', () => {
            const { state, planner } = offsetSetup(
                [
                    { ...A, effort: '2d' },
                    {
                        id: 'E',
                        start: { earliest: 'A.end' },
                        placement: '+1d',
                        effort: '1d',
                    },
                ],
                undefined,
                weekdays,
            );
            // A ends Wednesday 03-04; E sits on Thursday 03-05.
            expect(iso(state.entry('E').scheduled[0].start)).toBe(
                '2026-03-05T00:00:00Z',
            );
            expect(planner.apply(move('E', '09')).granted).toBe(true);
            expect(formatted(state, 'E')).toMatchObject({
                start: { earliest: '2d after A.end' },
                placement: '+1d',
            });
            schedule(state);
            expect(iso(state.entry('E').scheduled[0].start)).toBe(
                '2026-03-09T00:00:00Z',
            );
        });

        test('an unknown mode writes the placement', () => {
            const { state, planner } = offsetSetup([A, WITH_OFFSET]);
            planner.setMoveWrites('bogus');
            planner.apply(move('B', '08'));
            expect(formatted(state, 'B')).toMatchObject({
                start: { earliest: '1d after A.end' },
                placement: '+2d',
            });
        });
    });
});

describe('Planner offset edit', () => {
    const at = (iso) => Temporal.Instant.from(iso);
    const A = { id: 'A', start: { earliest: '2026-03-02' }, effort: '3d' };
    const B = { id: 'B', start: { earliest: '1d after A.end' }, effort: '1d' };
    const weekdays = TimeSet.weekly(
        Object.fromEntries(
            ['mon', 'tue', 'wed', 'thu', 'fri'].map((day) => [
                day,
                [['00:00', '24:00']],
            ]),
        ),
        'UTC',
    );
    function setup(specs, timeSets) {
        const state = new State({ now: NOW });
        if (timeSets) state.timeSets = timeSets;
        state.replaceAll(specs.map((spec) => parseEntry(spec, 'UTC').entry));
        schedule(state);
        return { state, planner: new Planner(state) };
    }
    const offset = (duration, extra) => ({
        type: 'offset',
        id: 'B',
        edge: 'start',
        list: 'earliest',
        ref: { id: 'A', edge: 'end' },
        offset: Temporal.Duration.from(duration),
        ...extra,
    });
    const startOfB = (state) => formatEntry(state.entry('B'), 'UTC').start;

    test('grows an offset and keeps the placement', () => {
        const { state, planner } = setup([A, { ...B, placement: '+1d' }]);
        expect(planner.apply(offset('P3D')).granted).toBe(true);
        expect(startOfB(state)).toEqual({ earliest: '3d after A.end' });
        expect(formatEntry(state.entry('B'), 'UTC').placement).toBe('+1d');
        schedule(state);
        expect(state.entry('B').scheduled[0].start.toString()).toBe(
            '2026-03-09T00:00:00Z',
        );
    });

    test('shrinks an offset to zero', () => {
        const { state, planner } = setup([A, B]);
        expect(planner.apply(offset('PT0S')).granted).toBe(true);
        expect(startOfB(state)).toEqual({ earliest: 'A.end' });
    });

    test('keeps the time set the offset counts in', () => {
        const { state, planner } = setup(
            [
                A,
                {
                    ...B,
                    start: {
                        earliest: {
                            after: 'A.end',
                            offset: { duration: '1d', in: 'office' },
                        },
                    },
                },
            ],
            new Map([['office', weekdays]]),
        );
        expect(planner.apply(offset('P2D')).granted).toBe(true);
        expect(state.entry('B').planned[0].start.earliest[0]).toMatchObject({
            offsetIn: 'office',
            offset: Temporal.Duration.from('P2D'),
        });
    });

    test('writes the offset of a milestone', () => {
        const { state, planner } = setup([
            A,
            {
                id: 'M',
                kind: 'milestone',
                end: { earliest: '1d after A.end' },
            },
        ]);
        const edit = offset('P2D', { id: 'M', edge: 'end' });
        expect(planner.apply(edit).granted).toBe(true);
        expect(formatEntry(state.entry('M'), 'UTC').end).toEqual({
            earliest: '2d after A.end',
        });
    });

    test('writes an offset of the latest list', () => {
        const { state, planner } = setup([
            { id: 'L', start: { earliest: '2026-03-02' }, effort: '1d' },
            {
                id: 'C',
                end: { latest: '1d before L.start' },
                effort: '1d',
            },
        ]);
        const edit = offset('P2D', {
            id: 'C',
            edge: 'end',
            list: 'latest',
            ref: { id: 'L', edge: 'start' },
        });
        expect(planner.apply(edit).granted).toBe(true);
        expect(formatEntry(state.entry('C'), 'UTC').end).toEqual({
            latest: '2d before L.start',
        });
    });

    test('rejects a dependency the edge does not have', () => {
        const { state, planner } = setup([A, B]);
        const before = state.entry('B');
        for (const edit of [
            offset('P1D', { edge: 'end' }),
            offset('P1D', { list: 'latest' }),
            offset('P1D', { ref: { id: 'A', edge: 'start' } }),
            offset('P1D', { ref: { id: 'X', edge: 'end' } }),
        ]) {
            expect(planner.apply(edit).rejection.code).toBe(
                'unknown-dependency',
            );
        }
        expect(state.entry('B')).toBe(before);
    });

    test('rejects an offset in months or years', () => {
        const { planner } = setup([A, B]);
        expect(planner.apply(offset('P1M')).rejection).toMatchObject({
            code: 'non-exact-offset',
            ids: ['B'],
        });
    });

    test('rejects a negative offset naming the dependency and where its offset is zero', () => {
        const { state, planner } = setup([A, B]);
        const limit = state.entry('B').planned[0].start.earliest[0];
        expect(planner.apply(offset('-P1D')).rejection).toMatchObject({
            code: 'invalid-edit',
            instant: at('2026-03-05T00:00Z'),
            limit,
        });
        expect(state.entry('B').planned[0].start.earliest[0]).toBe(limit);
    });

    test('rejects a malformed edit', () => {
        const { planner } = setup([A, B]);
        for (const edit of [
            offset('P1D', { offset: '1d' }),
            offset('P1D', { edge: 'middle' }),
            offset('P1D', { list: 'both' }),
            offset('P1D', { ref: 'A.end' }),
        ]) {
            expect(planner.apply(edit).rejection.code).toBe('invalid-edit');
        }
    });
});

describe('Planner time edit', () => {
    const at = (iso) => Temporal.Instant.from(`${iso}T00:00:00Z`);
    const A = { id: 'A', start: { earliest: '2026-03-02' }, effort: '2d' };
    function setup(specs = [A]) {
        const state = new State({ now: NOW });
        state.replaceAll(specs.map((spec) => parseEntry(spec, 'UTC').entry));
        schedule(state);
        return { state, planner: new Planner(state) };
    }
    const time = (id, edge, iso) => ({
        type: 'time',
        id,
        edge,
        instant: at(iso),
    });
    const formatted = (state, id) => formatEntry(state.entry(id), 'UTC');

    test('start replaces the time that sets the start', () => {
        const { state, planner } = setup();
        expect(planner.apply(time('A', 'start', '2026-03-05')).granted).toBe(
            true,
        );
        expect(formatted(state, 'A')).toMatchObject({
            start: { earliest: '2026-03-05' },
            effort: '2d',
        });
    });

    test('start beside a dependency that sets it appends a time', () => {
        const { state, planner } = setup([
            A,
            { id: 'B', start: { earliest: 'A.end' }, effort: '1d' },
        ]);
        expect(planner.apply(time('B', 'start', '2026-03-10')).granted).toBe(
            true,
        );
        expect(formatted(state, 'B').start).toEqual({
            earliest: ['A.end', '2026-03-10'],
        });
    });

    test('start beside a dependency that sets it replaces the own time there', () => {
        const { state, planner } = setup([
            A,
            {
                id: 'B',
                start: { earliest: ['2026-03-01', 'A.end'] },
                effort: '1d',
            },
        ]);
        expect(planner.apply(time('B', 'start', '2026-03-10')).granted).toBe(
            true,
        );
        expect(formatted(state, 'B').start).toEqual({
            earliest: ['2026-03-10', 'A.end'],
        });
    });

    test('end on a forward task writes end.latest and keeps the bar under flag', () => {
        const { state, planner } = setup();
        expect(planner.apply(time('A', 'end', '2026-03-09')).granted).toBe(
            true,
        );
        expect(formatted(state, 'A')).toMatchObject({
            start: { earliest: '2026-03-02' },
            end: { latest: '2026-03-09' },
            effort: '2d',
        });
    });

    test('end under fit sets the effort to the span', () => {
        const { state, planner } = setup();
        planner.setEffortFit('fit');
        expect(planner.effortFit).toBe('fit');
        expect(planner.apply(time('A', 'end', '2026-03-06')).granted).toBe(
            true,
        );
        expect(formatted(state, 'A')).toMatchObject({
            end: { latest: '2026-03-06' },
            effort: '4d',
        });
    });

    test('start under fit below zero effort is non-positive-effort', () => {
        const { planner } = setup();
        planner.setEffortFit('fit');
        expect(planner.apply(time('A', 'start', '2026-03-05'))).toMatchObject({
            granted: false,
            rejection: { code: 'non-positive-effort' },
        });
    });

    test('any mode but fit is flag', () => {
        const { planner } = setup();
        expect(planner.effortFit).toBe('flag');
        planner.setEffortFit('fit');
        planner.setEffortFit('other');
        expect(planner.effortFit).toBe('flag');
    });

    test('both writes start and end times keeping the effort', () => {
        const { state, planner } = setup();
        planner.setEffortFit('fit');
        expect(planner.apply(time('A', 'both', '2026-03-05')).granted).toBe(
            true,
        );
        expect(formatted(state, 'A')).toMatchObject({
            start: { earliest: '2026-03-05' },
            end: { latest: '2026-03-07' },
            effort: '2d',
        });
    });

    test('an at lock stays at', () => {
        const { state, planner } = setup([
            { id: 'C', start: { at: '2026-03-02' }, effort: '1d' },
        ]);
        expect(planner.apply(time('C', 'start', '2026-03-04')).granted).toBe(
            true,
        );
        expect(formatted(state, 'C').start).toEqual({ at: '2026-03-04' });
    });

    test('a milestone scheduled from its end replaces its latest time', () => {
        const { state, planner } = setup([
            { id: 'M', kind: 'milestone', end: { latest: '2026-03-09' } },
        ]);
        expect(planner.apply(time('M', 'end', '2026-03-11')).granted).toBe(
            true,
        );
        const m = formatted(state, 'M');
        expect(m.end).toEqual({ latest: '2026-03-11' });
        expect(m.start).toBeUndefined();
    });

    test('a milestone takes its time on the edge it is scheduled from', () => {
        const { state, planner } = setup([
            { id: 'M', kind: 'milestone', end: { latest: '2026-03-09' } },
        ]);
        expect(planner.apply(time('M', 'both', '2026-03-11')).granted).toBe(
            true,
        );
        const m = formatted(state, 'M');
        expect(m.end).toEqual({ latest: '2026-03-11' });
        expect(m.start).toBeUndefined();
    });

    test('clears a placement counted from the written edge', () => {
        const { state, planner } = setup([{ ...A, placement: '+1d' }]);
        planner.apply(time('A', 'start', '2026-03-05'));
        expect(formatted(state, 'A').placement).toBeUndefined();
    });

    test('keeps a placement counted from the other edge', () => {
        const { state, planner } = setup([{ ...A, placement: '+1d' }]);
        planner.apply(time('A', 'end', '2026-03-09'));
        expect(formatted(state, 'A').placement).toBe('+1d');
    });

    test('only the first start and last end change on several PlannedSlots', () => {
        const { state, planner } = setup([
            {
                id: 'P',
                planned: [
                    { effort: '1d', start: { earliest: '2026-03-02' } },
                    { effort: '1d', end: { latest: '2026-03-20' } },
                ],
            },
        ]);
        planner.setEffortFit('fit');
        expect(planner.apply(time('P', 'start', '2026-03-01')).granted).toBe(
            true,
        );
        const { planned } = formatted(state, 'P');
        expect(planned[0]).toMatchObject({
            effort: '2d',
            start: { earliest: '2026-03-01' },
        });
        expect(planned[1]).toEqual({
            effort: '1d',
            end: { latest: '2026-03-20' },
        });
    });

    test('a group is invalid-edit', () => {
        const { planner } = setup([
            A,
            {
                id: 'G',
                kind: 'group',
                start: { earliest: 'A.start' },
                end: { latest: 'A.end' },
            },
        ]);
        expect(planner.apply(time('G', 'start', '2026-03-05'))).toMatchObject({
            granted: false,
            rejection: { code: 'invalid-edit' },
        });
    });

    test('a malformed time edit is invalid-edit', () => {
        const { planner } = setup();
        expect(
            planner.apply({
                type: 'time',
                id: 'A',
                edge: 'middle',
                instant: at('2026-03-05'),
            }),
        ).toMatchObject({ rejection: { code: 'invalid-edit' } });
        expect(
            planner.apply({ type: 'time', id: 'A', edge: 'start' }),
        ).toMatchObject({ rejection: { code: 'invalid-edit' } });
    });
});
