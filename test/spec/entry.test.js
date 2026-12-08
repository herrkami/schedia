import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { formatEntry, parseEntry } from '../../src/spec/entry.js';

const tz = 'UTC';
const at = (iso) => Temporal.Instant.from(iso);
const parse = (spec, zone = tz) => parseEntry(spec, zone).entry;
const roundTrip = (spec) => formatEntry(parse(spec), tz);
const dependency = (
    ref,
    edge,
    side = 'after',
    offset = 'PT0S',
    offsetIn = null,
) => ({
    ref,
    edge,
    side,
    offset: Temporal.Duration.from(offset),
    offsetIn,
});

describe('parseEntry', () => {
    test('shorthand parses to one PlannedSlot with defaults', () => {
        const entry = parse({
            id: 'B',
            start: { earliest: ['2026-03-05', 'A.end'] },
            effort: '5d',
        });
        expect(entry).toMatchObject({
            id: 'B',
            name: 'B',
            kind: 'task',
            progress: 0,
            display: {},
            scheduled: [],
            window: null,
        });
        expect(entry.planned).toHaveLength(1);
        const [planned] = entry.planned;
        expect(planned.id).toBe('B#0');
        expect(planned.effort.toString()).toBe('P5D');
        expect(
            planned.start.earliest[0].equals(at('2026-03-05T00:00:00Z')),
        ).toBe(true);
        expect(planned.start.earliest[1]).toEqual(dependency('A', 'end'));
        expect(planned.end.latest).toEqual([]);
    });

    test('planned form equals the shorthand', () => {
        const short = parse({
            id: 'B',
            start: { earliest: ['2026-03-05', 'A.end'] },
            effort: '5d',
        });
        const long = parse({
            id: 'B',
            planned: [
                { start: { earliest: ['2026-03-05', 'A.end'] }, effort: '5d' },
            ],
        });
        expect(long).toEqual(short);
    });

    test('numeric id becomes a string', () => {
        expect(
            parse({ id: 7, start: { earliest: '2026-03-05' }, effort: '1d' })
                .id,
        ).toBe('7');
    });

    test('PlannedSlot ids count up', () => {
        const entry = parse({
            id: 'X',
            planned: [
                { start: { earliest: '2026-03-02' }, effort: '1d' },
                { start: { earliest: '2026-03-09' }, effort: '1d' },
            ],
        });
        expect(entry.planned.map((s) => s.id)).toEqual(['X#0', 'X#1']);
    });

    test.each([
        ['6d', '2026-03-08T10:00:00Z'],
        ['PT3H', '2026-03-02T13:00:00Z'],
        ['1d 2h', '2026-03-03T12:00:00Z'],
        ['1w', '2026-03-09T10:00:00Z'],
    ])('effort %s', (effort, end) => {
        const planned = parse({
            id: 't',
            start: { earliest: '2026-03-02 10:00' },
            effort,
        }).planned[0];
        const start = planned.start.earliest[0].toZonedDateTimeISO(tz);
        expect(start.add(planned.effort).toInstant().toString()).toBe(end);
    });

    test('date-only a latest end is exclusive', () => {
        const planned = parse({
            id: 't',
            start: { earliest: '2026-03-02' },
            end: { latest: '2026-03-06' },
            effort: '1d',
        }).planned[0];
        expect(planned.end.latest[0].toString()).toBe('2026-03-06T00:00:00Z');
    });

    test('a latest end with a time is exact', () => {
        const planned = parse({
            id: 't',
            start: { earliest: '2026-03-02' },
            end: { latest: '2026-03-06 12:00' },
            effort: '1d',
        }).planned[0];
        expect(planned.end.latest[0].toString()).toBe('2026-03-06T12:00:00Z');
    });

    test('dates are read in the time zone', () => {
        const planned = parse(
            { id: 't', start: { earliest: '2026-03-05' }, effort: '1d' },
            'Europe/Berlin',
        ).planned[0];
        expect(planned.start.earliest[0].toString()).toBe(
            '2026-03-04T23:00:00Z',
        );
    });
});

describe('effort units', () => {
    test('calendar units are rejected, weeks are exact', () => {
        expect(
            parseEntry(
                { id: 'A', start: { earliest: '2026-01-01' }, effort: '1mo' },
                'UTC',
            ).problem.code,
        ).toBe('invalid-spec');
        expect(
            parseEntry(
                { id: 'A', start: { earliest: '2026-01-01' }, effort: '1y' },
                'UTC',
            ).problem.code,
        ).toBe('invalid-spec');
        expect(
            parseEntry(
                { id: 'A', start: { earliest: '2026-01-01' }, effort: '1w' },
                'UTC',
            ).entry,
        ).toBeDefined();
    });
});

describe('display copies', () => {
    test('parse and format do not share display with the caller', () => {
        const spec = {
            id: 'A',
            start: { earliest: '2026-03-05' },
            effort: '1d',
            display: { color: 'red' },
        };
        const entry = parse(spec);
        spec.display.color = 'blue';
        expect(entry.display).toEqual({ color: 'red' });
        const formatted = formatEntry(entry, tz);
        formatted.display.color = 'green';
        expect(entry.display).toEqual({ color: 'red' });
    });
});

describe('display validation', () => {
    test.each(['abc', 5, null, ['a']])('rejects display %j', (display) => {
        const found = parseEntry(
            {
                id: 'A',
                start: { earliest: '2026-03-05' },
                effort: '1d',
                display,
            },
            tz,
        ).problem;
        expect(found.code).toBe('invalid-spec');
        expect(found.message).toContain('display');
    });
});

describe('parseEntry problems', () => {
    const problemOf = (spec) => parseEntry(spec, tz).problem;
    const ok = { start: { earliest: '2026-03-05' }, effort: '1d' };

    test.each([
        ['missing id', { ...ok }, 'id'],
        ['empty id', { id: '', ...ok }, 'id'],
        [
            'soon effort',
            { id: 'A', start: { earliest: '2026-03-05' }, effort: 'soon' },
            'effort',
        ],
        [
            'missing effort',
            { id: 'A', start: { earliest: '2026-03-05' } },
            'effort',
        ],
        ['unknown kind', { id: 'A', kind: 'foo', ...ok }, 'kind'],
        ['id with space', { id: 'Task 0', ...ok }, 'id'],
        ['id with dot', { id: 'a.b', ...ok }, 'id'],
        ['id with plus', { id: 'a+b', ...ok }, 'id'],
        [
            'dependency id with space',
            { id: 'A', start: { earliest: 'x y.end' }, effort: '1d' },
            'start.earliest',
        ],
        [
            'dependency with glued offset',
            { id: 'A', start: { earliest: 'B.start+2d' }, effort: '1d' },
            'start.earliest',
        ],
        [
            'milestone with effort',
            {
                id: 'M',
                kind: 'milestone',
                end: { latest: '2026-12-18' },
                effort: '1d',
            },
            'effort',
        ],
        [
            'group with effort',
            {
                id: 'P',
                kind: 'group',
                start: { earliest: 'A.start' },
                end: { latest: 'C.end' },
                effort: '1d',
            },
            'effort',
        ],
        [
            'group with two PlannedSlots',
            {
                id: 'P',
                kind: 'group',
                planned: [
                    {
                        start: { earliest: 'A.start' },
                        end: { latest: 'C.end' },
                    },
                    {
                        start: { earliest: 'A.start' },
                        end: { latest: 'C.end' },
                    },
                ],
            },
            'planned',
        ],
        [
            'offset in months',
            { id: 'A', start: { earliest: '1mo after B.end' }, effort: '1d' },
            'start.earliest',
        ],
        [
            'bad start',
            { id: 'A', start: { earliest: ['2026-03-05', 5] }, effort: '1d' },
            'start.earliest',
        ],
        ['bad end', { id: 'A', end: { latest: 5 }, ...ok }, 'end.latest'],
        ['progress too high', { id: 'A', progress: 101, ...ok }, 'progress'],
        ['negative progress', { id: 'A', progress: -1, ...ok }, 'progress'],
        [
            'planned and effort',
            { id: 'A', planned: [{ ...ok }], effort: '1d' },
            'planned',
        ],
        [
            'planned and start',
            {
                id: 'A',
                planned: [{ ...ok }],
                start: { earliest: '2026-03-05' },
            },
            'planned',
        ],
    ])('%s', (_, spec, field) => {
        const found = problemOf(spec);
        expect(found.code).toBe('invalid-spec');
        expect(found.message).toContain(field);
    });

    test.each(['0d', '-P1D'])('effort %s must be positive', (effort) => {
        const found = problemOf({
            id: 'A',
            start: { earliest: '2026-03-05' },
            effort,
        });
        expect(found).toMatchObject({ code: 'invalid-spec', ids: ['A'] });
        expect(found.message).toContain('effort: must be positive');
    });

    test('no limit at all gives missing-limit', () => {
        const found = problemOf({ id: 'B', effort: '1d' });
        expect(found).toMatchObject({ code: 'missing-limit', ids: ['B'] });
    });

    test('a task may have a limit on any edge', () => {
        expect(
            problemOf({ id: 'B', effort: '1d', start: { latest: 'A' } }),
        ).toBeUndefined();
        expect(
            problemOf({ id: 'B', effort: '1d', end: { earliest: 'A' } }),
        ).toBeUndefined();
    });

    test('a group needs limits on start and end', () => {
        const spec = { id: 'P', kind: 'group' };
        expect(
            problemOf({ ...spec, start: { earliest: 'A.start' } }).code,
        ).toBe('missing-limit');
        expect(problemOf({ ...spec, end: { latest: 'A.end' } }).code).toBe(
            'missing-limit',
        );
    });

    test('a milestone needs a limit', () => {
        expect(problemOf({ id: 'M', kind: 'milestone' }).code).toBe(
            'missing-limit',
        );
    });
});

describe('formatEntry', () => {
    test.each([
        { id: 'B', start: { earliest: ['2026-03-05', 'A.end'] }, effort: '5d' },
        {
            id: 'B',
            start: { earliest: '2026-03-05' },
            end: { latest: '2026-03-20' },
            effort: '5d',
        },
        {
            id: 'B',
            name: 'Review',
            progress: 40,
            display: { color: 'red' },
            planned: [
                { start: { earliest: '2026-03-05' }, effort: '2d' },
                {
                    start: { earliest: ['2026-03-12', 'A.start'] },
                    end: { latest: '2026-03-20' },
                    effort: '1d 2h',
                },
            ],
        },
    ])('round-trips canonical %#', (spec) => {
        expect(roundTrip(spec)).toEqual(spec);
    });

    test('omits the window', () => {
        const entry = parse({
            id: 'B',
            start: { earliest: '2026-03-05' },
            effort: '5d',
        });
        entry.window = {
            start: { earliest: at('2026-03-05T00:00:00Z'), latest: null },
            end: { earliest: null, latest: at('2026-03-20T00:00:00Z') },
        };
        expect(formatEntry(entry, tz)).toEqual({
            id: 'B',
            start: { earliest: '2026-03-05' },
            effort: '5d',
        });
    });

    test('effort is not balanced', () => {
        const spec = {
            id: 'B',
            start: { earliest: '2026-03-05' },
            effort: 'PT120H',
        };
        expect(roundTrip(spec).effort).toBe('120h');
    });

    test('shows a changed start and keeps dependencies', () => {
        const entry = parse({
            id: 'B',
            start: { earliest: ['2026-03-05', 'A.end'] },
            effort: '5d',
        });
        entry.planned[0].start.earliest[0] = at('2026-03-09T00:00:00Z');
        expect(formatEntry(entry, tz).start).toEqual({
            earliest: ['2026-03-09', 'A.end'],
        });
    });

    test('shows a changed effort', () => {
        const entry = parse({
            id: 'B',
            start: { earliest: '2026-03-05' },
            effort: '5d',
        });
        entry.planned[0].effort = Temporal.Duration.from('P2DT3H');
        expect(formatEntry(entry, tz).effort).toBe('2d 3h');
    });
});

describe('ids, offsets and kinds', () => {
    test.each(['task-0', 'uuid_1-2', 'A9'])('id %s is accepted', (id) => {
        expect(
            parse({ id, start: { earliest: '2026-03-05' }, effort: '1d' }).id,
        ).toBe(id);
    });

    test('a task may have only a latest end', () => {
        const entry = parse({
            id: 'C',
            effort: '3h',
            end: { latest: 'M.start' },
        });
        expect(entry.planned[0].start.earliest).toEqual([]);
        expect(entry.planned[0].end.latest).toEqual([dependency('M', 'start')]);
    });

    test('a milestone has zero effort', () => {
        const entry = parse({
            id: 'M',
            kind: 'milestone',
            end: { latest: '2026-12-18' },
        });
        expect(entry.kind).toBe('milestone');
        expect(entry.planned).toHaveLength(1);
        expect(entry.planned[0].effort.sign).toBe(0);
    });

    test('a group parses with zero effort', () => {
        const entry = parse({
            id: 'P',
            kind: 'group',
            start: { earliest: 'A.start' },
            end: { latest: 'C.end' },
        });
        expect(entry.planned[0].effort.sign).toBe(0);
    });

    test('formatEntry omits effort for group and milestone', () => {
        const group = {
            id: 'P',
            kind: 'group',
            start: { earliest: 'A.start' },
            end: { latest: 'C.end' },
        };
        const milestone = {
            id: 'M',
            kind: 'milestone',
            end: { latest: '2026-12-18' },
        };
        expect(roundTrip(group)).toEqual(group);
        expect(roundTrip(milestone)).toEqual(milestone);
    });

    test('offsets survive a round trip', () => {
        const spec = {
            id: 'B',
            effort: '8h',
            start: { earliest: ['1d before A.end', '2026-12-08'] },
            end: { latest: '2d after M.start' },
        };
        expect(roundTrip(spec)).toEqual(spec);
        expect(parse(spec).planned[0].start.earliest[0]).toEqual(
            dependency('A', 'end', 'before', 'P1D'),
        );
    });
});

describe('edge specs', () => {
    const problemOf = (spec) => parseEntry(spec, tz).problem;

    test('at locks both sides of an edge', () => {
        const [planned] = parse({
            id: 'P',
            kind: 'group',
            start: { at: 'design.start' },
            end: { at: ['launch.end', '2026-12-18'] },
        }).planned;
        expect(planned.start).toEqual({
            earliest: [dependency('design', 'start')],
            latest: [dependency('design', 'start')],
        });
        expect(planned.end.earliest).toEqual(planned.end.latest);
        expect(planned.end.latest).toHaveLength(2);
    });

    test('an offset in a TimeSet parses with offsetIn', () => {
        const [planned] = parse({
            id: 'B',
            effort: '1d',
            start: {
                earliest: {
                    after: 'A.end',
                    offset: { duration: '1d', in: 'office' },
                },
            },
        }).planned;
        expect(planned.start.earliest).toEqual([
            dependency('A', 'end', 'after', 'P1D', 'office'),
        ]);
    });

    test.each([
        [
            'a negative offset',
            { earliest: '-1d after A.end' },
            'start.earliest',
        ],
        [
            'an offset in months',
            { earliest: { after: 'A', offset: '1mo' } },
            'start',
        ],
        ['at with earliest', { at: 'A.end', earliest: 'A.end' }, 'at'],
        ['a time as dependency', { earliest: '1d after 2026-12-08' }, 'start'],
        ['the retired offset syntax', { earliest: '2026-12-08 + 1d' }, 'start'],
        ['at with latest', { at: 'A.end', latest: 'A.end' }, 'at'],
        ['an unknown field', { earliset: 'A.end' }, 'earliset'],
        ['a bare limit', 'A.end', 'start'],
    ])('%s is invalid', (_, start, field) => {
        const found = problemOf({ id: 'B', effort: '1d', start });
        expect(found).toMatchObject({ code: 'invalid-spec', ids: ['B'] });
        expect(found.message).toContain(field);
    });

    test.each([
        ['from', 'start'],
        ['until', 'end'],
    ])('%s is invalid and names %s', (key, edge) => {
        const spec = { id: 'B', effort: '1d', [key]: '2026-03-05' };
        for (const found of [
            problemOf(spec),
            problemOf({ id: 'B', planned: [{ ...spec, id: undefined }] }),
        ]) {
            expect(found).toMatchObject({ code: 'invalid-spec', ids: ['B'] });
            expect(found.message).toContain(edge);
        }
    });

    test.each([
        [{ at: 'A.end' }],
        [{ earliest: 'A.end', latest: ['2026-03-20', 'B.start'] }],
        [{ earliest: ['A.end', '2026-03-05'], latest: '2026-03-20' }],
        [{ latest: { before: 'B.start' } }],
        [
            {
                earliest: {
                    after: 'A.end',
                    offset: { duration: '1d', in: 'office' },
                },
            },
        ],
        [{ at: ['2d after A.end', '2026-03-05'] }],
    ])('round-trips the end %j', (end) => {
        const spec = { id: 'C', effort: '1d', end };
        expect(roundTrip(spec)).toEqual(spec);
    });

    test('writes at for equal earliest and latest lists', () => {
        const spec = {
            id: 'C',
            effort: '1d',
            start: { earliest: '1d after A.end', latest: '1d after A.end' },
        };
        expect(roundTrip(spec).start).toEqual({ at: '1d after A.end' });
    });
});

describe('placement', () => {
    const ok = { id: 'A', start: { earliest: 'B.end' }, effort: '1d' };
    const problemOf = (spec) => parseEntry(spec, tz).problem;

    test.each(['+2d', '-1d 4h'])('%s survives a round trip', (placement) => {
        const spec = { ...ok, placement };
        expect(roundTrip(spec)).toEqual(spec);
    });

    test('parses to a sign and a duration', () => {
        expect(parse({ ...ok, placement: '-1d 4h' }).placement).toEqual({
            sign: -1,
            duration: Temporal.Duration.from({ days: 1, hours: 4 }),
        });
        expect(parse(ok).placement).toBeNull();
    });

    test('a zero placement is omitted', () => {
        expect(parse({ ...ok, placement: '+0d' }).placement).toBeNull();
        expect(roundTrip({ ...ok, placement: '+0d' })).toEqual(ok);
    });

    test.each([
        ['months', { ...ok, placement: '+1mo' }],
        ['no sign', { ...ok, placement: '2d' }],
        ['not a duration', { ...ok, placement: '+soon' }],
        [
            'a group',
            {
                id: 'G',
                kind: 'group',
                start: { earliest: 'B.start' },
                end: { latest: 'C.end' },
                placement: '+1d',
            },
        ],
    ])('%s is invalid', (_, spec) => {
        const problem = problemOf(spec);
        expect(problem.code).toBe('invalid-spec');
        expect(problem.message).toMatch(/^placement: /);
    });
});
