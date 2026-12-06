import { describe, expect, test } from 'vitest';
import { Planner } from '../../src/core/planner.js';
import { State } from '../../src/core/state.js';
import { schedule } from '../../src/core/scheduler.js';
import { TimeSet } from '../../src/time/time_set.js';
import { parseEntry } from '../../src/spec/index.js';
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

    test('raises a move to the latest start.earliest anchor', () => {
        const { planner } = clampSetup(A, B);
        const { edit, limit } = planner.clamp(moveB, NOW);
        expect(iso(edit.from)).toBe('2026-03-06T00:00:00Z');
        expect(iso(limit.instant)).toBe('2026-03-06T00:00:00Z');
        expect(limit.description).toBe('1d after A.end');
        expect(planner.apply(edit).granted).toBe(true);
    });

    test('raises a move to now when now is later than the anchor', () => {
        const { planner } = clampSetup(A, B);
        const now = at('2026-03-08T00:00Z');
        const { edit, limit } = planner.clamp(moveB, now);
        expect(iso(edit.from)).toBe('2026-03-08T00:00:00Z');
        expect(limit).toEqual({
            instant: now,
            description: 'now',
            anchor: null,
        });
    });

    test('an entry with done effort is not raised to now', () => {
        const { planner } = clampSetup(A, { ...B, progress: 50 });
        const now = at('2026-03-08T00:00Z');
        const later = {
            ...moveB,
            from: at('2026-03-07T00:00Z'),
        };
        expect(planner.clamp(later, now)).toEqual({ edit: later, limit: null });
        expect(planner.clamp(moveB, now).limit.description).toBe(
            '1d after A.end',
        );
    });

    test('a milestone ignores now', () => {
        const { planner } = clampSetup({
            id: 'M',
            kind: 'milestone',
            start: { earliest: '2026-03-02' },
        });
        const now = at('2026-03-11T00:00Z');
        const move = { type: 'move', id: 'M', from: at('2026-03-03T00:00Z') };
        expect(planner.clamp(move, now)).toEqual({ edit: move, limit: null });
    });

    test('raises the start of a move without an earliest start to now', () => {
        const { planner } = clampSetup({
            id: 'C',
            end: { latest: '2026-03-10' },
            effort: '2d',
        });
        const now = at('2026-03-05T00:00Z');
        const { edit, limit } = planner.clamp(
            { type: 'move', id: 'C', from: at('2026-03-02T00:00Z') },
            now,
        );
        expect(iso(edit.from)).toBe('2026-03-05T00:00:00Z');
        expect(limit.description).toBe('now');
    });

    test('a limit between snap steps clamps to the next step', () => {
        const { planner } = clampSetup(A, B);
        const now = at('2026-03-08T10:00Z');
        const { edit, limit } = planner.clamp(moveB, now);
        expect(iso(edit.from)).toBe('2026-03-09T00:00:00Z');
        expect(limit).toEqual({
            instant: now,
            description: 'now',
            anchor: null,
        });
    });

    test('a resize start is raised to the anchor', () => {
        const { planner } = clampSetup(A, { ...B, effort: '3d' });
        const { edit, limit } = planner.clamp(
            { type: 'resize', id: 'B', from: at('2026-03-03T00:00Z') },
            NOW,
        );
        expect(iso(edit.from)).toBe('2026-03-06T00:00:00Z');
        expect(limit.description).toBe('1d after A.end');
    });

    test('a resize keeps at least one snap step', () => {
        const { planner } = clampSetup(A);
        const toEnd = planner.clamp(
            { type: 'resize', id: 'A', end: at('2026-03-01T00:00Z') },
            NOW,
        );
        expect(iso(toEnd.edit.end)).toBe('2026-03-03T00:00:00Z');
        expect(toEnd.limit).toBeNull();
        const toStart = planner.clamp(
            { type: 'resize', id: 'A', from: at('2026-03-09T00:00Z') },
            NOW,
        );
        expect(iso(toStart.edit.from)).toBe('2026-03-04T00:00:00Z');
        expect(planner.apply(toStart.edit).granted).toBe(true);
    });

    test('rejections that cannot be clamped pass through', () => {
        const { state, planner } = clampSetup(A);
        expect(
            planner.clamp({ type: 'move', id: 'X', from: NOW }, NOW),
        ).toMatchObject({
            granted: false,
            rejection: { code: 'unknown-entry' },
        });
        expect(planner.clamp({ type: 'move', id: 'A' }, NOW)).toMatchObject({
            granted: false,
            rejection: { code: 'invalid-edit' },
        });
        expect(planner.clamp(null, NOW).granted).toBe(false);
        const progress = { type: 'progress', id: 'A', progress: 75 };
        expect(planner.clamp(progress, NOW)).toEqual({
            edit: progress,
            limit: null,
        });
        expect(state.entry('A').progress).toBe(0);
    });
});
