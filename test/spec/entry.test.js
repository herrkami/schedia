import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { formatEntry, parseEntry } from '../../src/spec/entry.js';

const tz = 'UTC';
const at = (iso) => Temporal.Instant.from(iso);
const parse = (spec, zone = tz) => parseEntry(spec, zone).entry;
const roundTrip = (spec) => formatEntry(parse(spec), tz);

describe('parseEntry', () => {
    test('shorthand parses to one PlannedSlot with defaults', () => {
        const entry = parse({
            id: 'B',
            from: ['2026-03-05', 'A.end'],
            effort: '5d',
        });
        expect(entry).toMatchObject({
            id: 'B',
            name: 'B',
            kind: 'task',
            progress: 0,
            display: {},
            scheduled: [],
            latestEnd: null,
            slack: null,
        });
        expect(entry.planned).toHaveLength(1);
        const [planned] = entry.planned;
        expect(planned.id).toBe('B#0');
        expect(planned.effort.toString()).toBe('P5D');
        expect(planned.from[0].equals(at('2026-03-05T00:00:00Z'))).toBe(true);
        expect(planned.from[1]).toEqual({ ref: 'A', at: 'end' });
        expect(planned.until).toEqual([]);
    });

    test('planned form equals the shorthand', () => {
        const short = parse({
            id: 'B',
            from: ['2026-03-05', 'A.end'],
            effort: '5d',
        });
        const long = parse({
            id: 'B',
            planned: [{ from: ['2026-03-05', 'A.end'], effort: '5d' }],
        });
        expect(long).toEqual(short);
    });

    test('numeric id becomes a string', () => {
        expect(parse({ id: 7, from: '2026-03-05', effort: '1d' }).id).toBe('7');
    });

    test('PlannedSlot ids count up', () => {
        const entry = parse({
            id: 'X',
            planned: [
                { from: '2026-03-02', effort: '1d' },
                { from: '2026-03-09', effort: '1d' },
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
            from: '2026-03-02 10:00',
            effort,
        }).planned[0];
        const start = planned.from[0].toZonedDateTimeISO(tz);
        expect(start.add(planned.effort).toInstant().toString()).toBe(end);
    });

    test('date-only until is exclusive', () => {
        const planned = parse({
            id: 't',
            from: '2026-03-02',
            until: '2026-03-06',
            effort: '1d',
        }).planned[0];
        expect(planned.until[0].toString()).toBe('2026-03-06T00:00:00Z');
    });

    test('until with time is exact', () => {
        const planned = parse({
            id: 't',
            from: '2026-03-02',
            until: '2026-03-06 12:00',
            effort: '1d',
        }).planned[0];
        expect(planned.until[0].toString()).toBe('2026-03-06T12:00:00Z');
    });

    test('dates are read in the time zone', () => {
        const planned = parse(
            { id: 't', from: '2026-03-05', effort: '1d' },
            'Europe/Berlin',
        ).planned[0];
        expect(planned.from[0].toString()).toBe('2026-03-04T23:00:00Z');
    });
});

describe('effort units', () => {
    test('calendar units are rejected, weeks are exact', () => {
        expect(
            parseEntry({ id: 'A', from: '2026-01-01', effort: '1mo' }, 'UTC')
                .problem.code,
        ).toBe('invalid-spec');
        expect(
            parseEntry({ id: 'A', from: '2026-01-01', effort: '1y' }, 'UTC')
                .problem.code,
        ).toBe('invalid-spec');
        expect(
            parseEntry({ id: 'A', from: '2026-01-01', effort: '1w' }, 'UTC')
                .entry,
        ).toBeDefined();
    });
});

describe('display copies', () => {
    test('parse and format do not share display with the caller', () => {
        const spec = {
            id: 'A',
            from: '2026-03-05',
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
            { id: 'A', from: '2026-03-05', effort: '1d', display },
            tz,
        ).problem;
        expect(found.code).toBe('invalid-spec');
        expect(found.message).toContain('display');
    });
});

describe('parseEntry problems', () => {
    const problemOf = (spec) => parseEntry(spec, tz).problem;
    const ok = { from: '2026-03-05', effort: '1d' };

    test.each([
        ['missing id', { ...ok }, 'id'],
        ['empty id', { id: '', ...ok }, 'id'],
        [
            'soon effort',
            { id: 'A', from: '2026-03-05', effort: 'soon' },
            'effort',
        ],
        ['missing effort', { id: 'A', from: '2026-03-05' }, 'effort'],
        ['unknown kind', { id: 'A', kind: 'foo', ...ok }, 'kind'],
        ['id with space', { id: 'Task 0', ...ok }, 'id'],
        ['id with dot', { id: 'a.b', ...ok }, 'id'],
        ['id with plus', { id: 'a+b', ...ok }, 'id'],
        [
            'reference id with space',
            { id: 'A', from: 'x y.end', effort: '1d' },
            'from',
        ],
        [
            'reference with glued offset',
            { id: 'A', from: 'B.start+2d', effort: '1d' },
            'from',
        ],
        [
            'milestone with effort',
            { id: 'M', kind: 'milestone', until: '2026-12-18', effort: '1d' },
            'effort',
        ],
        [
            'group with effort',
            {
                id: 'P',
                kind: 'group',
                from: 'A.start',
                until: 'C.end',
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
                    { from: 'A.start', until: 'C.end' },
                    { from: 'A.start', until: 'C.end' },
                ],
            },
            'planned',
        ],
        [
            'offset in months',
            { id: 'A', from: 'B.end + 1mo', effort: '1d' },
            'from',
        ],
        [
            'bad from',
            { id: 'A', from: ['2026-03-05', 5], effort: '1d' },
            'from',
        ],
        ['bad until', { id: 'A', until: 5, ...ok }, 'until'],
        ['progress too high', { id: 'A', progress: 101, ...ok }, 'progress'],
        ['negative progress', { id: 'A', progress: -1, ...ok }, 'progress'],
        [
            'planned and effort',
            { id: 'A', planned: [{ ...ok }], effort: '1d' },
            'planned',
        ],
        [
            'planned and from',
            { id: 'A', planned: [{ ...ok }], from: '2026-03-05' },
            'planned',
        ],
    ])('%s', (_, spec, field) => {
        const found = problemOf(spec);
        expect(found.code).toBe('invalid-spec');
        expect(found.message).toContain(field);
    });

    test.each(['0d', '-P1D'])('effort %s must be positive', (effort) => {
        const found = problemOf({ id: 'A', from: '2026-03-05', effort });
        expect(found).toMatchObject({ code: 'invalid-spec', ids: ['A'] });
        expect(found.message).toContain('effort: must be positive');
    });

    test('no bound at all gives missing-bound', () => {
        const found = problemOf({ id: 'B', effort: '1d' });
        expect(found).toMatchObject({ code: 'missing-bound', ids: ['B'] });
    });

    test('a group needs a from and an until', () => {
        const spec = { id: 'P', kind: 'group' };
        expect(problemOf({ ...spec, from: 'A.start' }).code).toBe(
            'missing-bound',
        );
        expect(problemOf({ ...spec, until: 'A.end' }).code).toBe(
            'missing-bound',
        );
    });

    test('a milestone needs a bound', () => {
        expect(problemOf({ id: 'M', kind: 'milestone' }).code).toBe(
            'missing-bound',
        );
    });
});

describe('formatEntry', () => {
    test.each([
        { id: 'B', from: ['2026-03-05', 'A.end'], effort: '5d' },
        { id: 'B', from: '2026-03-05', until: '2026-03-20', effort: '5d' },
        {
            id: 'B',
            name: 'Review',
            progress: 40,
            display: { color: 'red' },
            planned: [
                { from: '2026-03-05', effort: '2d' },
                {
                    from: ['2026-03-12', 'A.start'],
                    until: '2026-03-20',
                    effort: '1d 2h',
                },
            ],
        },
    ])('round-trips canonical %#', (spec) => {
        expect(roundTrip(spec)).toEqual(spec);
    });

    test('omits latest end and slack', () => {
        const entry = parse({ id: 'B', from: '2026-03-05', effort: '5d' });
        entry.latestEnd = at('2026-03-20T00:00:00Z');
        entry.slack = Temporal.Duration.from('P2D');
        expect(formatEntry(entry, tz)).toEqual({
            id: 'B',
            from: '2026-03-05',
            effort: '5d',
        });
    });

    test('effort is not balanced', () => {
        const spec = { id: 'B', from: '2026-03-05', effort: 'PT120H' };
        expect(roundTrip(spec).effort).toBe('120h');
    });

    test('shows a changed start and keeps references', () => {
        const entry = parse({
            id: 'B',
            from: ['2026-03-05', 'A.end'],
            effort: '5d',
        });
        entry.planned[0].from[0] = at('2026-03-09T00:00:00Z');
        expect(formatEntry(entry, tz).from).toEqual(['2026-03-09', 'A.end']);
    });

    test('shows a changed effort', () => {
        const entry = parse({ id: 'B', from: '2026-03-05', effort: '5d' });
        entry.planned[0].effort = Temporal.Duration.from('P2DT3H');
        expect(formatEntry(entry, tz).effort).toBe('2d 3h');
    });
});

describe('ids, offsets and kinds', () => {
    test.each(['task-0', 'uuid_1-2', 'A9'])('id %s is accepted', (id) => {
        expect(parse({ id, from: '2026-03-05', effort: '1d' }).id).toBe(id);
    });

    test('a task may have only until', () => {
        const entry = parse({ id: 'C', effort: '3h', until: 'M.start' });
        expect(entry.planned[0].from).toEqual([]);
        expect(entry.planned[0].until).toEqual([{ ref: 'M', at: 'start' }]);
    });

    test('a milestone has zero effort', () => {
        const entry = parse({
            id: 'M',
            kind: 'milestone',
            until: '2026-12-18',
        });
        expect(entry.kind).toBe('milestone');
        expect(entry.planned).toHaveLength(1);
        expect(entry.planned[0].effort.sign).toBe(0);
    });

    test('a group parses with zero effort', () => {
        const entry = parse({
            id: 'P',
            kind: 'group',
            from: 'A.start',
            until: 'C.end',
        });
        expect(entry.planned[0].effort.sign).toBe(0);
    });

    test('formatEntry omits effort for group and milestone', () => {
        const group = {
            id: 'P',
            kind: 'group',
            from: 'A.start',
            until: 'C.end',
        };
        const milestone = { id: 'M', kind: 'milestone', until: '2026-12-18' };
        expect(roundTrip(group)).toEqual(group);
        expect(roundTrip(milestone)).toEqual(milestone);
    });

    test('offsets survive a round trip', () => {
        const spec = {
            id: 'B',
            effort: '8h',
            from: ['A.end - 1d', '2026-12-08'],
            until: 'M.start + 2d',
        };
        expect(roundTrip(spec)).toEqual(spec);
        expect(parse(spec).planned[0].from[0].offset.toString()).toBe('-P1D');
    });
});
