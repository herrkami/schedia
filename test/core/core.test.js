import { describe, expect, test, vi } from 'vitest';
import { Core } from '../../src/core/index.js';
import { keptProblems, refusalOf } from '../../src/core/refusal.js';
import { formatState, parseEntry, parseState } from '../../src/spec/index.js';
import { Temporal } from '../../src/time/temporal_utils.js';
import { TimeSet } from '../../src/time/time_set.js';

// Before every test date.
const NOW = Temporal.Instant.from('2026-01-01T00:00:00Z');

const A = { id: 'A', start: { earliest: '2026-03-02' }, effort: '2d' };
const B = {
    id: 'B',
    start: { earliest: ['2026-03-01', 'A.end'] },
    effort: '1d',
};

function setup(specs = [A, B]) {
    const core = new Core({ now: NOW });
    core.load({ entries: specs.map((spec) => parseEntry(spec, 'UTC').entry) });
    const events = [];
    core.on('change', (e) => events.push(['change', e]));
    core.on('reject', (e) => events.push(['reject', e]));
    return { core, events };
}

const startOf = (core, id) =>
    core.state.entry(id).scheduled[0].start.toString();
const entry = (spec) => parseEntry(spec, 'UTC').entry;

describe('Core#setSnap', () => {
    test.each(['PT0S', '-P1D'])('ignores a snap of %s', (snap) => {
        const { core } = setup();
        core.setSnap(Temporal.Duration.from(snap));
        core.request({
            type: 'move',
            id: 'A',
            from: Temporal.Instant.from('2026-03-04T10:00:00Z'),
        });
        expect(startOf(core, 'A')).toBe('2026-03-04T00:00:00Z');
    });
});

describe('Core requests', () => {
    test('move snaps, pushes dependents and emits one change', () => {
        const { core, events } = setup();
        const result = core.request({
            type: 'move',
            id: 'A',
            from: Temporal.Instant.from('2026-03-04T10:00:00Z'),
        });
        expect(result.granted).toBe(true);
        expect(startOf(core, 'A')).toBe('2026-03-04T00:00:00Z');
        expect(startOf(core, 'B')).toBe('2026-03-06T00:00:00Z');
        expect([...result.changed].sort()).toEqual(['A', 'B']);
        expect(events.map(([name]) => name)).toEqual(['change']);
    });

    test('move before a dependency is rejected and leaves the state intact', () => {
        const { core, events } = setup();
        const before = formatState(core.state);
        const result = core.request({
            type: 'move',
            id: 'B',
            from: Temporal.Instant.from('2026-03-03T00:00:00Z'),
        });
        expect(result.granted).toBe(false);
        expect(result.rejection).toMatchObject({
            code: 'outside-slack',
            ids: ['B', 'A'],
            limit: core.state.entry('B').planned[0].start.earliest[1],
        });
        expect(formatState(core.state)).toEqual(before);
        expect(events.map(([name]) => name)).toEqual(['reject']);
    });

    test('resize to the start is rejected', () => {
        const { core } = setup();
        const result = core.request({
            type: 'resize',
            id: 'A',
            end: Temporal.Instant.from('2026-03-02T00:00:00Z'),
        });
        expect(result.rejection.code).toBe('non-positive-effort');
    });

    test('resize changes from and end', () => {
        const { core } = setup();
        core.request({
            type: 'resize',
            id: 'A',
            from: Temporal.Instant.from('2026-03-03T00:00:00Z'),
            end: Temporal.Instant.from('2026-03-06T00:00:00Z'),
        });
        expect(core.state.entry('A').scheduled[0].end.toString()).toBe(
            '2026-03-06T00:00:00Z',
        );
        expect(startOf(core, 'B')).toBe('2026-03-06T00:00:00Z');
    });

    test('move writes a placement and keeps the limits', () => {
        const { core } = setup(
            [A, { id: 'B', start: { earliest: ['A.end', '2026-03-01'] } }].map(
                (s) => ({
                    effort: '1d',
                    ...s,
                }),
            ),
        );
        core.request({
            type: 'move',
            id: 'B',
            from: Temporal.Instant.from('2026-03-10T00:00:00Z'),
        });
        expect(formatState(core.state).entries[1]).toMatchObject({
            start: { earliest: ['A.end', '2026-03-01'] },
            placement: '+6d',
        });
        expect(startOf(core, 'B')).toBe('2026-03-10T00:00:00Z');
    });

    test('unknown entry', () => {
        const { core } = setup();
        const result = core.request({
            type: 'move',
            id: 'X',
            from: Temporal.Instant.from('2026-03-04T00:00:00Z'),
        });
        expect(result.rejection.code).toBe('unknown-entry');
    });

    test('add: duplicate id and unknown dependency', () => {
        const { core } = setup();
        expect(
            core.request({ type: 'add', entry: entry(A) }).rejection.code,
        ).toBe('duplicate-entry');
        expect(
            core.request({
                type: 'add',
                entry: entry({
                    id: 'C',
                    start: { earliest: ['2026-03-01', 'Z.end'] },
                    effort: '1d',
                }),
            }).rejection.code,
        ).toBe('unknown-ref');
    });

    test('add grants and schedules', () => {
        const { core } = setup();
        const result = core.request({
            type: 'add',
            entry: entry({
                id: 'C',
                start: { earliest: ['2026-03-01', 'B.end'] },
                effort: '1d',
            }),
        });
        expect(result.granted).toBe(true);
        expect(startOf(core, 'C')).toBe('2026-03-05T00:00:00Z');
    });

    test('update creating a cycle is rejected', () => {
        const { core } = setup();
        const result = core.request({
            type: 'update',
            id: 'A',
            entry: entry({
                id: 'A',
                start: { earliest: ['2026-03-01', 'B.end'] },
                effort: '2d',
            }),
        });
        expect(result.rejection.code).toBe('cycle');
        expect(startOf(core, 'A')).toBe('2026-03-02T00:00:00Z');
    });

    test('remove drops dependencies in dependents', () => {
        const { core } = setup([
            A,
            {
                id: 'B',
                start: { earliest: ['A.end', '2026-03-09'] },
                effort: '1d',
            },
        ]);
        const result = core.request({ type: 'remove', id: 'A' });
        expect([...result.changed].sort()).toEqual(['A', 'B']);
        expect(core.state.entry('A')).toBeUndefined();
        expect(formatState(core.state).entries[0].start).toEqual({
            earliest: '2026-03-09',
        });
        expect(startOf(core, 'B')).toBe('2026-03-09T00:00:00Z');
    });

    test('remove makes a dependent start at its own earliest start', () => {
        const { core } = setup([
            A,
            {
                id: 'B',
                start: { earliest: ['A.end', '2026-03-03'] },
                effort: '1d',
            },
        ]);
        expect(startOf(core, 'B')).toBe('2026-03-04T00:00:00Z');
        core.request({ type: 'remove', id: 'A' });
        expect(startOf(core, 'B')).toBe('2026-03-03T00:00:00Z');
    });

    test('progress is clamped', () => {
        const { core } = setup();
        core.request({ type: 'progress', id: 'A', progress: 150 });
        expect(core.state.entry('A').progress).toBe(100);
        core.request({ type: 'progress', id: 'A', progress: -5 });
        expect(core.state.entry('A').progress).toBe(0);
    });
});

describe('Core load', () => {
    test('a cycle yields a problem, not an exception', () => {
        const core = new Core({ now: NOW });
        const { problems } = core.load({
            entries: [
                entry({
                    id: 'A',
                    start: { earliest: ['2026-03-02', 'B.end'] },
                    effort: '1d',
                }),
                entry({
                    id: 'B',
                    start: { earliest: ['2026-03-01', 'A.end'] },
                    effort: '1d',
                }),
            ],
        });
        expect(problems.map((p) => p.code)).toContain('cycle');
    });

    test('an effort in years yields a problem, not an exception', () => {
        const core = new Core({ now: NOW });
        const hand = {
            ...entry(A),
            planned: [
                {
                    ...entry(A).planned[0],
                    effort: Temporal.Duration.from('P1Y'),
                },
            ],
        };
        const { problems } = core.load({ entries: [hand] });
        expect(problems.map((p) => p.code)).toEqual(['non-exact-effort']);
        expect(core.state.entry('A').scheduled).toEqual([]);
    });

    test('emits change with all ids', () => {
        const core = new Core({ now: NOW });
        const seen = [];
        core.on('change', (e) => seen.push(e));
        core.load({ entries: [entry(A), entry(B)] });
        expect([...seen[0].changed].sort()).toEqual(['A', 'B']);
    });
});

describe('Core snap', () => {
    test('setSnap changes the granularity', () => {
        const core = new Core({ now: NOW });
        core.setSnap(Temporal.Duration.from('PT1H'));
        expect(
            core.snap(Temporal.Instant.from('2026-03-04T10:20:00Z')).toString(),
        ).toBe('2026-03-04T10:00:00Z');
    });
});

describe('Core edge cases', () => {
    const loop = [
        { id: 'A', start: { earliest: ['2026-03-02', 'B.end'] }, effort: '1d' },
        { id: 'B', start: { earliest: ['2026-03-02', 'A.end'] }, effort: '1d' },
        { id: 'C', start: { earliest: ['2026-03-02', 'B.end'] }, effort: '1d' },
    ];

    test('a loaded cycle does not block an unrelated add', () => {
        const { core } = setup(loop);
        const result = core.request({
            type: 'add',
            entry: entry({
                id: 'D',
                start: { earliest: '2026-03-02' },
                effort: '1d',
            }),
        });
        expect(result.granted).toBe(true);
    });

    test('an update closing a new cycle names only the new members', () => {
        const { core } = setup([
            { id: 'A', start: { earliest: '2026-03-02' }, effort: '1d' },
            {
                id: 'B',
                start: { earliest: ['2026-03-02', 'A.end'] },
                effort: '1d',
            },
            {
                id: 'C',
                start: { earliest: ['2026-03-02', 'B.end'] },
                effort: '1d',
            },
            {
                id: 'D',
                start: { earliest: ['2026-03-02', 'C.end'] },
                effort: '1d',
            },
        ]);
        const result = core.request({
            type: 'update',
            id: 'B',
            entry: entry({
                id: 'B',
                start: { earliest: ['2026-03-02', 'C.end'] },
                effort: '1d',
            }),
        });
        expect(result.rejection.code).toBe('cycle');
        expect([...result.rejection.ids].sort()).toEqual(['B', 'C']);
    });

    test('move of an entry with a dependency to an unknown entry does not throw', () => {
        const { core } = setup([
            {
                id: 'B',
                start: { earliest: ['2026-03-01', 'Z.end'] },
                effort: '1d',
            },
        ]);
        const result = core.request({
            type: 'move',
            id: 'B',
            from: Temporal.Instant.from('2026-03-05T00:00:00Z'),
        });
        expect(result.granted).toBe(true);
    });

    test('an entry without PlannedSlots is rejected', () => {
        const { core } = setup();
        const bare = { ...entry(A), id: 'E', planned: [] };
        expect(core.request({ type: 'add', entry: bare }).rejection.code).toBe(
            'non-positive-effort',
        );
    });
});

describe('Core malformed edits', () => {
    const at = (iso) => Temporal.Instant.from(iso);

    test.each([
        ['an unknown type', { type: 'shift', id: 'A' }],
        ['no edit', null],
        ['move without from', { type: 'move', id: 'A' }],
        [
            'move with a string from',
            { type: 'move', id: 'A', from: '2026-03-04' },
        ],
        ['resize without from or end', { type: 'resize', id: 'A' }],
        [
            'resize with an effort',
            {
                type: 'resize',
                id: 'A',
                effort: Temporal.Duration.from('P2D'),
            },
        ],
        [
            'resize with a string from',
            { type: 'resize', id: 'A', from: '2026-03-04' },
        ],
        [
            'resize with a string end',
            { type: 'resize', id: 'A', end: '2026-03-04' },
        ],
        ['progress NaN', { type: 'progress', id: 'A', progress: NaN }],
        ['progress as a string', { type: 'progress', id: 'A', progress: '30' }],
        ['add without an entry', { type: 'add' }],
        ['update without an entry', { type: 'update', id: 'A' }],
        ['remove without an id', { type: 'remove' }],
    ])('%s is rejected as invalid-edit', (_, edit) => {
        const { core, events } = setup();
        const before = formatState(core.state);
        let result;
        expect(() => (result = core.request(edit))).not.toThrow();
        expect(result.granted).toBe(false);
        expect(result.rejection.code).toBe('invalid-edit');
        expect(formatState(core.state)).toEqual(before);
        expect(events.map(([name]) => name)).toEqual(['reject']);
        // The state stays schedulable.
        expect(
            core.request({
                type: 'move',
                id: 'A',
                from: at('2026-03-03T00:00:00Z'),
            }).granted,
        ).toBe(true);
    });

    test('a well-formed edit of an unknown entry is still unknown-entry', () => {
        const { core } = setup();
        expect(
            core.request({ type: 'progress', id: 'X', progress: 10 }).rejection
                .code,
        ).toBe('unknown-entry');
    });
});

describe('Core resize snap', () => {
    test('resize snaps the end and derives the effort from it', () => {
        const { core } = setup();
        core.request({
            type: 'resize',
            id: 'A',
            end: Temporal.Instant.from('2026-03-04T13:00:00Z'),
        });
        expect(formatState(core.state).entries[0].effort).toBe('3d');
        expect(core.state.entry('A').scheduled[0].end.toString()).toBe(
            '2026-03-05T00:00:00Z',
        );
    });

    test('resize snaps the end in the state time zone', () => {
        const core = new Core({ now: NOW, timeZone: 'Europe/Berlin' });
        core.load({
            entries: [
                parseEntry(
                    {
                        id: 'A',
                        start: { earliest: '2026-03-28' },
                        effort: '1d',
                    },
                    'Europe/Berlin',
                ).entry,
            ],
        });
        core.request({
            type: 'resize',
            id: 'A',
            end: Temporal.Instant.from('2026-03-29T08:00:00Z'),
        });
        expect(formatState(core.state).entries[0].effort).toBe('1d');
    });

    describe('a started task', () => {
        // Done 03-01..03-03, remaining 03-03..03-05.
        function startedSetup() {
            const core = new Core({
                now: Temporal.Instant.from('2026-03-11T00:00Z'),
            });
            core.load({
                entries: [
                    entry({
                        id: 'T',
                        start: { earliest: '2026-03-01' },
                        effort: '4d',
                        progress: 50,
                    }),
                ],
            });
            return core;
        }
        const effortOf = (core) => formatState(core.state).entries[0].effort;

        test('a resize of the end adds only its travel to the effort', () => {
            const core = startedSetup();
            core.request({
                type: 'resize',
                id: 'T',
                end: Temporal.Instant.from('2026-03-06T00:00:00Z'),
            });
            expect(effortOf(core)).toBe('5d');
        });

        test('a resize of the start earlier grows into the placement', () => {
            const core = new Core({
                now: Temporal.Instant.from('2026-03-11T00:00Z'),
            });
            core.load({
                entries: [
                    entry({
                        id: 'T',
                        start: { earliest: '2026-02-26' },
                        placement: '+3d',
                        effort: '4d',
                        progress: 50,
                    }),
                ],
            });
            core.request({
                type: 'resize',
                id: 'T',
                from: Temporal.Instant.from('2026-02-28T00:00:00Z'),
            });
            expect(formatState(core.state).entries[0]).toMatchObject({
                effort: '5d',
                placement: '+2d',
            });
            expect(startOf(core, 'T')).toBe('2026-02-28T00:00:00Z');
        });

        test('a resize of the start adds only its travel to the effort', () => {
            const core = startedSetup();
            core.request({
                type: 'resize',
                id: 'T',
                from: Temporal.Instant.from('2026-03-02T00:00:00Z'),
            });
            expect(effortOf(core)).toBe('3d');
            expect(startOf(core, 'T')).toBe('2026-03-02T00:00:00Z');
        });
    });

    test('a resize that snaps to zero effort is rejected', () => {
        const { core } = setup();
        const result = core.request({
            type: 'resize',
            id: 'A',
            end: Temporal.Instant.from('2026-03-02T05:00:00Z'),
        });
        expect(result.rejection.code).toBe('non-positive-effort');
        expect(formatState(core.state).entries[0].effort).toBe('2d');
    });
});

describe('load', () => {
    const stateSpec = {
        timeZone: 'Europe/Berlin',
        timeSets: { office: { weekly: { mon: [['09:00', '17:00']] } } },
        availability: 'office',
        entries: [],
    };

    test('keeps timeSets and availability', () => {
        const core = new Core({ now: NOW });
        const { timeSets, availability, entries } = parseState(stateSpec);
        core.load({
            timeZone: 'Europe/Berlin',
            timeSets,
            availability,
            entries,
        });
        expect(core.state.availability).toBe(availability);
        expect(core.state.timeSets).toBe(timeSets);
    });

    test('a load without them resets to always and none', () => {
        const core = new Core({ now: NOW });
        const { timeSets, availability } = parseState(stateSpec);
        core.load({ timeSets, availability, entries: [] });
        core.load({ entries: [] });
        expect(core.state.availability).toBe(TimeSet.always);
        expect(core.state.timeSets.size).toBe(0);
    });
});

describe('Core now', () => {
    const day = (md) => Temporal.Instant.from(`2026-${md}T00:00:00Z`);

    test('setNow reschedules and moves nothing', () => {
        const core = new Core({ now: day('03-01') });
        core.load({
            entries: [
                entry({
                    id: 'A',
                    start: { earliest: '2026-03-01' },
                    effort: '2d',
                }),
            ],
        });
        const changes = [];
        core.on('change', (e) => changes.push(e));

        expect([...core.setNow(day('03-05')).changed]).toEqual([]);
        expect(changes).toHaveLength(1);
        expect(changes[0].problems.map(({ code }) => code)).toEqual([
            'overdue-effort',
        ]);
        expect(startOf(core, 'A')).toBe('2026-03-01T00:00:00Z');
        expect(core.now()).toEqual(day('03-05'));

        const before = Temporal.Now.instant();
        expect([...core.setNow(null).changed]).toEqual([]);
        expect(startOf(core, 'A')).toBe('2026-03-01T00:00:00Z');
        expect(
            Temporal.Instant.compare(core.now(), before),
        ).toBeGreaterThanOrEqual(0);
    });

    test('following the clock, now is the last schedule run', () => {
        const clock = vi
            .spyOn(Temporal.Now, 'instant')
            .mockReturnValue(day('03-01'));
        try {
            const core = new Core();
            core.load({
                entries: [
                    entry({
                        id: 'A',
                        start: { earliest: '2026-03-01' },
                        effort: '2d',
                    }),
                ],
            });
            clock.mockReturnValue(day('03-02'));
            expect(core.now()).toEqual(day('03-01'));
            expect(core.now()).toEqual(core.state.scheduledAt);
        } finally {
            clock.mockRestore();
        }
    });

    test('now survives a load', () => {
        const core = new Core();
        core.setNow(day('03-05'));
        const { problems } = core.load({
            entries: [
                entry({
                    id: 'A',
                    start: { earliest: '2026-03-01' },
                    effort: '2d',
                }),
            ],
        });
        expect(core.now()).toEqual(day('03-05'));
        expect(problems.map(({ code }) => code)).toEqual(['overdue-effort']);
    });
});

describe('Core preview', () => {
    const at = (iso) => Temporal.Instant.from(iso);

    test('a time edit previews its written limit, fitted under effort_fit fit', () => {
        const { core } = setup([A]);
        core.setEffortFit('fit');
        const preview = core.preview({
            type: 'time',
            id: 'A',
            edge: 'end',
            instant: at('2026-03-06T00:00Z'),
        });
        expect(preview.granted).toBe(true);
        const [planned] = preview.entries.get('A').planned;
        expect(planned.end.latest).toEqual([at('2026-03-06T00:00Z')]);
        expect(planned.effort.total('hours')).toBe(96);
        expect(core.state.entry('A').planned[0].end.latest).toEqual([]);
    });

    test('a time step short of the dependency that sets the start is refused there', () => {
        const { core } = setup([
            A,
            { id: 'B', start: { earliest: 'A.end' }, effort: '1d' },
        ]);
        const limit = core.state.entry('B').planned[0].start.earliest[0];
        const time = (edge, iso) => ({
            type: 'time',
            id: 'B',
            edge,
            instant: at(iso),
        });
        expect(
            core.preview(time('start', '2026-03-06T00:00Z')).refusal,
        ).toBeNull();
        expect(
            core.preview(time('start', '2026-03-03T00:00Z')).refusal,
        ).toEqual({
            cause: { instant: at('2026-03-04T00:00Z'), limit },
        });
        expect(
            core.preview(time('both', '2026-03-03T00:00Z')).refusal?.cause
                .instant,
        ).toEqual(at('2026-03-04T00:00Z'));
    });

    test('an end time leaves a forward bar in place under flag, not under fit', () => {
        const { core } = setup([A]);
        const later = {
            type: 'time',
            id: 'A',
            edge: 'end',
            instant: at('2026-03-09T00:00Z'),
        };
        const flagged = core.preview(later);
        expect(flagged.refusal).toBeNull();
        expect(flagged.entries.get('A').scheduled.at(-1).end).toEqual(
            at('2026-03-04T00:00Z'),
        );
        core.setEffortFit('fit');
        const fitted = core.preview(later);
        expect(fitted.refusal).toBeNull();
        expect(fitted.entries.get('A').scheduled.at(-1).end).toEqual(
            at('2026-03-09T00:00Z'),
        );
    });

    test('an end time before the scheduled end under flag makes the bar late, not refused', () => {
        const { core } = setup([A]);
        const earlier = core.preview({
            type: 'time',
            id: 'A',
            edge: 'end',
            instant: at('2026-03-03T00:00Z'),
        });
        expect(earlier.refusal).toBeNull();
        expect(earlier.entries.get('A').missedLatest).not.toBeNull();
    });

    test('a latest time on a milestone placed at its earliest is not refused', () => {
        const { core } = setup([
            {
                id: 'M',
                kind: 'milestone',
                start: { earliest: '2026-03-04' },
                end: { latest: '2026-03-06' },
            },
        ]);
        const later = core.preview({
            type: 'time',
            id: 'M',
            edge: 'end',
            instant: at('2026-03-08T00:00Z'),
        });
        expect(later.refusal).toBeNull();
    });

    test('a time that makes another entry late is not refused', () => {
        const { core } = setup([A, { ...B, end: { latest: '2026-03-06' } }]);
        const later = core.preview({
            type: 'time',
            id: 'A',
            edge: 'start',
            instant: at('2026-03-05T00:00Z'),
        });
        expect(later.refusal).toBeNull();
        expect(later.entries.get('B').missedLatest).not.toBeNull();
    });

    test('previews an edit with its dependents and leaves the state', () => {
        const { core, events } = setup();
        const before = formatState(core.state);
        const realA = core.state.entry('A');
        const preview = core.preview({
            type: 'move',
            id: 'A',
            from: at('2026-03-04T00:00Z'),
        });
        expect(preview.granted).toBe(true);
        expect(preview.refusal).toBeNull();
        expect([...preview.entries.keys()].sort()).toEqual(['A', 'B']);
        expect(preview.entries.get('A').scheduled[0].start.toString()).toBe(
            '2026-03-04T00:00:00Z',
        );
        expect(preview.entries.get('B').scheduled[0].start.toString()).toBe(
            '2026-03-06T00:00:00Z',
        );
        expect(preview.entries.get('B')).toHaveProperty('window');
        expect(core.state.entry('A')).toBe(realA);
        expect(startOf(core, 'A')).toBe('2026-03-02T00:00:00Z');
        expect(formatState(core.state)).toEqual(before);
        expect(events).toEqual([]);
    });

    test('a preview before the dependency is outside-slack', () => {
        const { core } = setup();
        const preview = core.preview({
            type: 'move',
            id: 'B',
            from: at('2026-03-01T00:00Z'),
        });
        expect(preview).toMatchObject({
            granted: false,
            rejection: { code: 'outside-slack', ids: ['B', 'A'] },
        });
    });

    test('previews a move before now unclamped', () => {
        const core = new Core({ now: at('2026-03-10T00:00Z') });
        core.load({ entries: [entry(A)] });
        const preview = core.preview({
            type: 'move',
            id: 'A',
            from: at('2026-03-03T00:00Z'),
        });
        expect(preview.refusal).toBeNull();
        expect(preview.edit.from.toString()).toBe('2026-03-03T00:00:00Z');
        expect(preview.entries.get('A').scheduled[0].start.toString()).toBe(
            '2026-03-03T00:00:00Z',
        );
    });

    test('a preview that cannot be granted is a rejection, never a throw', () => {
        const { core, events } = setup([
            A,
            {
                id: 'G',
                kind: 'group',
                start: { earliest: 'A.start' },
                end: { latest: 'A.end' },
            },
        ]);
        const edits = [
            { type: 'move', id: 'G', from: at('2026-03-04T00:00Z') },
            { type: 'move', id: 'X', from: at('2026-03-04T00:00Z') },
            { type: 'move', id: 'A', from: '2026-03-04' },
            null,
            { type: 'bogus', id: 'A' },
            { type: 'update', id: 'A', entry: { id: 'A', planned: [{}] } },
        ];
        for (const edit of edits) {
            expect(core.preview(edit).granted).toBe(false);
        }
        expect(events).toEqual([]);
    });

    test('previews a progress edit, which moves nothing', () => {
        const core = new Core({ now: at('2026-03-03T00:00Z') });
        core.load({ entries: [entry(A)] });
        const preview = core.preview({
            type: 'progress',
            id: 'A',
            progress: 75,
        });
        expect(preview.granted).toBe(true);
        expect(preview.entries.size).toBe(0);
        expect(core.state.entry('A').progress ?? 0).toBe(0);
    });

    test('previews at the now of the last schedule run', () => {
        const clock = vi
            .spyOn(Temporal.Now, 'instant')
            .mockReturnValue(at('2026-03-03T10:00Z'));
        try {
            const core = new Core();
            core.load({
                entries: [
                    entry({ ...A, progress: 50 }),
                    entry({
                        id: 'C',
                        start: { earliest: '2026-04-01' },
                        effort: '1d',
                    }),
                ],
            });
            clock.mockReturnValue(at('2026-03-03T11:00Z'));
            const preview = core.preview({
                type: 'move',
                id: 'C',
                from: at('2026-04-02T00:00Z'),
            });
            expect([...preview.entries.keys()]).toEqual(['C']);
        } finally {
            clock.mockRestore();
        }
    });
});

describe('Core late marks follow the dependency target', () => {
    const at = (iso) => Temporal.Instant.from(iso);
    // x is late only once y starts before 12-08.
    const xBeforeY = [
        { id: 'y', start: { earliest: '2026-12-10' }, effort: '1d' },
        {
            id: 'x',
            start: { earliest: '2026-12-05' },
            end: { latest: '1d before y.start' },
            effort: '2d',
        },
    ];
    const updateY = {
        type: 'update',
        id: 'y',
        entry: entry({
            id: 'y',
            start: { earliest: '2026-12-07' },
            effort: '1d',
        }),
    };

    test('a request lists an entry whose missed latest changed', () => {
        const { core, events } = setup(xBeforeY);
        const result = core.request(updateY);
        expect([...result.changed].sort()).toEqual(['x', 'y']);
        const [, change] = events[0];
        expect([...change.changed].sort()).toEqual(['x', 'y']);
        expect(change.problems.map(({ code }) => code)).toEqual(['late']);
    });

    test('a preview carries the missed latest of such an entry', () => {
        const { core } = setup(xBeforeY);
        const preview = core.preview(updateY);
        expect([...preview.entries.keys()].sort()).toEqual(['x', 'y']);
        expect(preview.entries.get('x').missedLatest.instant).toEqual(
            at('2026-12-06T00:00Z'),
        );
        expect(preview.entries.get('y').missedLatest).toBe(null);
    });

    test("a preview measures lateness against the previewed target's edge", () => {
        const { core } = setup([
            { id: 'draft', start: { earliest: '2026-03-02' }, effort: '2d' },
            {
                id: 'translate',
                start: { earliest: 'draft.end' },
                end: { latest: '2d after draft.end' },
                effort: '4d',
            },
        ]);
        const preview = core.preview({
            type: 'move',
            id: 'draft',
            from: at('2026-03-04T00:00Z'),
        });
        const translate = preview.entries.get('translate');
        // Draft ends 03-06 in the preview, 03-04 in the State.
        expect(translate.missedLatest.instant).toEqual(at('2026-03-08T00:00Z'));
        expect(translate.scheduled.at(-1).end).toEqual(at('2026-03-10T00:00Z'));
    });
});

describe('Core preview refusal', () => {
    const at = (iso) => Temporal.Instant.from(iso);
    const move = (id, iso) => ({ type: 'move', id, from: at(iso) });
    const resizeEnd = (id, iso) => ({ type: 'resize', id, end: at(iso) });
    const weekdays = TimeSet.weekly(
        Object.fromEntries(
            ['mon', 'tue', 'wed', 'thu', 'fri'].map((day) => [
                day,
                [['00:00', '24:00']],
            ]),
        ),
        'UTC',
    );
    const dependentEndingBy = (latest) => ({
        id: 'B',
        start: { earliest: 'A.end' },
        end: { latest },
        effort: '1d',
    });

    test('a step that makes a dependent newly late is refused with its limit', () => {
        const { core } = setup([A, dependentEndingBy('2026-03-06')]);
        const preview = core.preview(resizeEnd('A', '2026-03-06T00:00Z'));
        expect(preview.granted).toBe(true);
        expect(preview.refusal).toEqual({
            cause: {
                instant: at('2026-03-06T00:00Z'),
                limit: core.state.entry('B').planned[0].end.latest[0],
            },
        });
        expect(
            core.preview(resizeEnd('A', '2026-03-05T00:00Z')).refusal,
        ).toBeNull();
    });

    test('a move giving way to a dependent is refused with its limit', () => {
        const { core } = setup([A, dependentEndingBy('2026-03-06')]);
        const preview = core.preview(move('A', '2026-03-04T00:00Z'));
        expect(preview.entries.get('A').scheduled[0].start).toEqual(
            at('2026-03-03T00:00Z'),
        );
        expect(preview.refusal).toEqual({
            cause: {
                instant: at('2026-03-06T00:00Z'),
                limit: core.state.entry('B').planned[0].end.latest[0],
            },
        });
    });

    test('giving way names the dependent limit before its own', () => {
        const { core } = setup([
            { ...A, end: { latest: '2026-03-10' } },
            dependentEndingBy('2026-03-07'),
        ]);
        const preview = core.preview(move('A', '2026-03-05T00:00Z'));
        expect(preview.entries.get('A').scheduled[0].start).toEqual(
            at('2026-03-04T00:00Z'),
        );
        expect(preview.refusal).toEqual({
            cause: {
                instant: at('2026-03-07T00:00Z'),
                limit: core.state.entry('B').planned[0].end.latest[0],
            },
        });
    });

    test('an edge that landed later is refused with the earliest cause', () => {
        // The State as a preview of B asked before A's end.
        const { core } = setup();
        const refusal = refusalOf(
            core.state,
            move('B', '2026-03-02T00:00Z'),
            core.problems,
            keptProblems(core.problems),
        );
        expect(refusal).toEqual({
            cause: {
                instant: at('2026-03-04T00:00Z'),
                limit: core.state.entry('B').planned[0].start.earliest[1],
            },
        });
    });

    test('a move asked in unavailable time is not refused', () => {
        const core = new Core({ now: NOW });
        core.load({ availability: weekdays, entries: [entry(A)] });
        // Saturday 03-07 lands on Monday 03-09.
        const preview = core.preview(move('A', '2026-03-07T00:00Z'));
        expect(preview.entries.get('A').scheduled[0].start).toEqual(
            at('2026-03-09T00:00Z'),
        );
        expect(preview.refusal).toBeNull();
    });

    test('a new conflict is refused with its limit on the dragged entry', () => {
        const { core } = setup([
            A,
            {
                id: 'D',
                start: { earliest: 'A.end' },
                end: { latest: '3d after A.end' },
                effort: '3d',
            },
        ]);
        expect(core.problems).toEqual([]);
        const preview = core.preview(resizeEnd('D', '2026-03-09T00:00Z'));
        const [endLatest] = core.state.entry('D').planned[0].end.latest;
        expect(preview.refusal).toEqual({
            cause: { instant: at('2026-03-07T00:00Z'), limit: endLatest },
        });
    });

    test('a new conflict names its first limit on the dragged entry, else its first', () => {
        const C = { id: 'C', start: { earliest: '2026-03-01' }, effort: '1d' };
        const { core } = setup([A, B, C]);
        const [onA] = core.state.entry('A').planned[0].start.earliest;
        const onB = core.state.entry('B').planned[0].start.earliest[1];
        const conflict = {
            code: 'conflict',
            ids: ['A', 'B'],
            limits: [onA, onB],
        };
        const causeFor = (id) =>
            refusalOf(
                core.state,
                { type: 'progress', id, progress: 1 },
                [conflict],
                keptProblems([]),
            ).cause;
        expect(causeFor('B')).toEqual({
            instant: at('2026-03-04T00:00Z'),
            limit: onB,
        });
        expect(causeFor('C')).toEqual({
            instant: at('2026-03-02T00:00Z'),
            limit: onA,
        });
    });

    test('an entry already late moved later is not refused', () => {
        const { core } = setup([A, dependentEndingBy('2026-03-04')]);
        const preview = core.preview(resizeEnd('A', '2026-03-06T00:00Z'));
        expect(preview.refusal).toBeNull();
    });

    test('a + placement that gives way is refused with the end limit', () => {
        const { core } = setup([
            {
                id: 'T',
                start: { earliest: '2026-03-02' },
                end: { latest: '2026-03-06' },
                effort: '2d',
            },
        ]);
        expect(core.preview(move('T', '2026-03-04T00:00Z')).refusal).toBeNull();
        const preview = core.preview(move('T', '2026-03-05T00:00Z'));
        expect(preview.entries.get('T').scheduled[0].start).toEqual(
            at('2026-03-04T00:00Z'),
        );
        expect(preview.refusal).toEqual({
            cause: {
                instant: at('2026-03-06T00:00Z'),
                limit: core.state.entry('T').planned[0].end.latest[0],
            },
        });
    });

    test('a move before the earliest allowed start is refused with that dependency', () => {
        const { core } = setup();
        const preview = core.preview(move('B', '2026-03-01T00:00Z'));
        expect(preview.granted).toBe(false);
        expect(preview.rejection.code).toBe('outside-slack');
        expect(preview.refusal).toEqual({
            cause: {
                instant: at('2026-03-04T00:00Z'),
                limit: core.state.entry('B').planned[0].start.earliest[1],
            },
        });
    });

    test('a rejection without a limit is refused without a cause limit', () => {
        const { core } = setup();
        const preview = core.preview(move('X', '2026-03-01T00:00Z'));
        expect(preview.refusal).toEqual({
            cause: { instant: null, limit: null },
        });
    });

    test('a conflict keeps its identity across two previews', () => {
        const { core } = setup([
            A,
            {
                id: 'D',
                start: { earliest: 'A.end' },
                end: { latest: '2d after A.end' },
                effort: '3d',
            },
        ]);
        expect(core.problems.map(({ code }) => code)).toEqual([
            'conflict',
            'late',
        ]);
        for (const iso of ['2026-03-03T00:00Z', '2026-03-04T00:00Z'])
            expect(core.preview(move('A', iso)).refusal).toBeNull();
    });

    test('step goes one snap step later or earlier', () => {
        const { core } = setup();
        expect(core.step(at('2026-03-04T00:00Z'), 1)).toEqual(
            at('2026-03-05T00:00Z'),
        );
        expect(core.step(at('2026-03-04T00:00Z'), -1)).toEqual(
            at('2026-03-03T00:00Z'),
        );
    });
});

describe('Core offset drags', () => {
    const at = (iso) => Temporal.Instant.from(iso);
    const days = (n) => Temporal.Duration.from({ days: n });
    const weekdays = TimeSet.weekly(
        Object.fromEntries(
            ['mon', 'tue', 'wed', 'thu', 'fri'].map((day) => [
                day,
                [['00:00', '24:00']],
            ]),
        ),
        'UTC',
    );
    const afterA = {
        edge: 'start',
        list: 'earliest',
        ref: { id: 'A', edge: 'end' },
        side: 'after',
    };
    const withOffset = (startEarliest, more = {}) => ({
        id: 'G',
        start: { earliest: startEarliest },
        effort: '1d',
        ...more,
    });
    const load = (specs, timeSets = new Map()) => {
        const core = new Core({ now: NOW });
        core.load({ timeSets, entries: specs.map(entry) });
        return core;
    };
    const offsetAt = (core, dependencyKey, iso) =>
        core.offsetAt({ id: 'G', ...dependencyKey }, at(iso));

    test('offsetAt is the offset that puts the bound there, negative past the anchor', () => {
        // A ends 03-04; G starts 03-05.
        const core = load([A, withOffset('1d after A.end')]);
        expect(offsetAt(core, afterA, '2026-03-07T00:00Z')).toEqual(days(3));
        expect(offsetAt(core, afterA, '2026-03-04T00:00Z').sign).toBe(0);
        expect(offsetAt(core, afterA, '2026-03-03T00:00Z')).toEqual(days(-1));
    });

    test('offsetAt measures from the anchor while the edge is late', () => {
        // A ends 03-04; G's bound is 03-06, G ends 03-08.
        const core = load([
            A,
            {
                id: 'G',
                start: { earliest: 'A.end' },
                end: { latest: '2d after A.end' },
                effort: '4d',
            },
        ]);
        const afterAEnd = { ...afterA, edge: 'end', list: 'latest' };
        expect(offsetAt(core, afterAEnd, '2026-03-05T00:00Z')).toEqual(days(1));
    });

    test('an offset edit that creates a conflict is not refused', () => {
        // G needs 4d from A's end (03-04); 4d after A.end holds, 2d cannot.
        const core = load([
            A,
            {
                id: 'G',
                start: { earliest: 'A.end' },
                end: { latest: '4d after A.end' },
                effort: '4d',
            },
        ]);
        expect(core.problems).toEqual([]);
        const edit = {
            type: 'offset',
            id: 'G',
            edge: 'end',
            list: 'latest',
            ref: { id: 'A', edge: 'end' },
            side: 'after',
            offset: days(2),
        };
        const preview = core.preview(edit);
        expect(preview.granted).toBe(true);
        expect(preview.refusal).toBeNull();
        core.request(edit);
        expect(core.problems.map(({ code }) => code)).toContain('conflict');
    });

    test('an offset edit of a dependency already late is not refused for that lateness', () => {
        // A ends 03-04; G ends 03-06, 3d after its latest end 03-03.
        const core = load([
            A,
            {
                id: 'G',
                start: { earliest: '2026-03-03' },
                end: { latest: '1d before A.end' },
                effort: '3d',
            },
        ]);
        expect(core.problems.map(({ code }) => code)).toContain('late');
        const preview = core.preview({
            type: 'offset',
            id: 'G',
            edge: 'end',
            list: 'latest',
            ref: { id: 'A', edge: 'end' },
            side: 'before',
            offset: days(0),
        });
        expect(preview.granted).toBe(true);
        expect(preview.refusal).toBeNull();
    });

    test('offsetAt measures from the anchor, wherever a placement puts the edge', () => {
        const core = load([
            A,
            withOffset('1d after A.end', { placement: '+1d' }),
        ]);
        expect(startOf(core, 'G')).toBe('2026-03-06T00:00:00Z');
        expect(offsetAt(core, afterA, '2026-03-05T00:00Z')).toEqual(days(1));
        expect(offsetAt(core, afterA, '2026-03-07T00:00Z')).toEqual(days(3));
    });

    test('offsetAt of a before dependency in end.latest counts toward the dependency', () => {
        const core = load([
            { id: 'L', start: { earliest: '2026-03-10' }, effort: '1d' },
            { id: 'G', end: { latest: '1d before L.start' }, effort: '1d' },
        ]);
        const beforeL = {
            edge: 'end',
            list: 'latest',
            ref: { id: 'L', edge: 'start' },
            side: 'before',
        };
        expect(offsetAt(core, beforeL, '2026-03-07T00:00Z')).toEqual(days(3));
        expect(offsetAt(core, beforeL, '2026-03-11T00:00Z')).toEqual(days(-1));
    });

    test('offsetAt measures from the anchor while the offset does not set the edge', () => {
        const core = load([
            { id: 'L', start: { earliest: '2026-03-10' }, effort: '1d' },
            {
                id: 'G',
                start: { earliest: '2026-03-01' },
                end: { latest: '1d before L.start' },
                effort: '1d',
            },
        ]);
        const beforeL = {
            edge: 'end',
            list: 'latest',
            ref: { id: 'L', edge: 'start' },
            side: 'before',
        };
        // G ends 03-02, before its bound 03-09.
        expect(offsetAt(core, beforeL, '2026-03-08T00:00Z')).toEqual(days(2));
        expect(offsetAt(core, beforeL, '2026-03-10T00:00Z').sign).toBe(0);
        expect(offsetAt(core, beforeL, '2026-03-02T00:00Z')).toEqual(days(8));
    });

    test('an offset in a TimeSet is measured and stepped in it', () => {
        // A ends Wed 03-04; G starts Thu 03-05.
        const core = load(
            [
                A,
                withOffset({
                    after: 'A.end',
                    offset: { duration: '1d', in: 'weekdays' },
                }),
            ],
            new Map([['weekdays', weekdays]]),
        );
        const dependencyKey = { id: 'G', ...afterA };
        expect(offsetAt(core, afterA, '2026-03-09T00:00Z')).toEqual(days(3));
        expect(core.step(at('2026-03-06T00:00Z'), 1, dependencyKey)).toEqual(
            at('2026-03-07T00:00Z'),
        );
        expect(core.step(at('2026-03-07T00:00Z'), 1, dependencyKey)).toEqual(
            at('2026-03-10T00:00Z'),
        );
        expect(core.step(at('2026-03-10T00:00Z'), -1, dependencyKey)).toEqual(
            at('2026-03-09T00:00Z'),
        );
        expect(core.step(at('2026-03-07T00:00Z'), 1)).toEqual(
            at('2026-03-08T00:00Z'),
        );
    });

    test('the preview of a depend carries the new planned of its entry', () => {
        const core = load([
            A,
            { id: 'G', start: { earliest: '2026-03-09' }, effort: '1d' },
        ]);
        const preview = core.preview({
            type: 'depend',
            id: 'G',
            edge: 'start',
            ref: { id: 'A', edge: 'end' },
        });
        expect(preview.entries.get('G').planned[0].start.earliest).toHaveLength(
            2,
        );
    });

    test('the preview of an offset edit carries the new planned', () => {
        const core = load([A, withOffset('1d after A.end')]);
        const preview = core.preview({
            type: 'offset',
            id: 'G',
            ...afterA,
            offset: days(3),
        });
        const [limit] = preview.entries.get('G').planned[0].start.earliest;
        expect(limit.offset).toEqual(days(3));
    });
});
