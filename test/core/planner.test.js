import { describe, expect, test } from 'vitest';
import { Planner } from '../../src/core/planner.js';
import { State } from '../../src/core/state.js';
import { schedule } from '../../src/core/scheduler.js';
import { TimeSet } from '../../src/time/time_set.js';
import { parseEntry } from '../../src/spec/index.js';
import { Temporal } from '../../src/time/temporal_utils.js';

function setup() {
    const state = new State();
    state.replaceAll([
        parseEntry({ id: 'A', from: '2026-03-02', effort: '2d' }, 'UTC').entry,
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
        expect(state.entry('A').planned[0].from[0].toString()).toBe(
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
            add({ id: 'M', kind: 'milestone', until: '2026-03-09' }).granted,
        ).toBe(true);
        expect(
            add({ id: 'P', kind: 'group', from: 'A.start', until: 'M.end' })
                .granted,
        ).toBe(true);
        const task = parseEntry(
            { id: 'T', from: '2026-03-02', effort: '1d' },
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
            { id: 'M', kind: 'milestone', until: '2026-03-09' },
            'UTC',
        ).entry;
        const [slot] = milestone.planned;
        const bad = [
            [{ ...slot, effort: Temporal.Duration.from('PT1H') }],
            [{ ...slot, effort: Temporal.Duration.from('-PT1H') }],
            [slot, { ...slot, id: 'M#1' }],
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
                { id: 'Q', from: '2026-03-02', effort: '1d' },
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
    const planned = (id, effort, from) => ({
        id,
        effort: Temporal.Duration.from(effort),
        from,
        until: [],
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
        const state = new State({ timeZone: 'UTC', availability: weekdays });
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
        expect(state.entry('A').planned[0].from[0]).toEqual(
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
        const state = new State({ timeZone: 'UTC' });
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
