import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { formatEntry, parseEntry } from '../../src/spec/entry.js';

const tz = 'UTC';
const at = (iso) => Temporal.Instant.from(iso);
const parse = (spec, zone = tz) => parseEntry(spec, zone).entry;
const roundTrip = (spec) => formatEntry(parse(spec), tz);

describe('parseEntry', () => {
    test('shorthand parses to one slot with defaults', () => {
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
        });
        expect(entry.planned).toHaveLength(1);
        const [slot] = entry.planned;
        expect(slot.id).toBe('B#0');
        expect(slot.effort.toString()).toBe('P5D');
        expect(slot.from[0].equals(at('2026-03-05T00:00:00Z'))).toBe(true);
        expect(slot.from[1]).toEqual({ ref: 'A', at: 'end' });
        expect(slot.until).toEqual([]);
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

    test('slot ids count up', () => {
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
        const slot = parse({
            id: 't',
            from: '2026-03-02 10:00',
            effort,
        }).planned[0];
        const start = slot.from[0].toZonedDateTimeISO(tz);
        expect(start.add(slot.effort).toInstant().toString()).toBe(end);
    });

    test('date-only until is exclusive', () => {
        const slot = parse({
            id: 't',
            from: '2026-03-02',
            until: '2026-03-06',
            effort: '1d',
        }).planned[0];
        expect(slot.until[0].toString()).toBe('2026-03-06T00:00:00Z');
    });

    test('until with time is exact', () => {
        const slot = parse({
            id: 't',
            from: '2026-03-02',
            until: '2026-03-06 12:00',
            effort: '1d',
        }).planned[0];
        expect(slot.until[0].toString()).toBe('2026-03-06T12:00:00Z');
    });

    test('dates are read in the time zone', () => {
        const slot = parse(
            { id: 't', from: '2026-03-05', effort: '1d' },
            'Europe/Berlin',
        ).planned[0];
        expect(slot.from[0].toString()).toBe('2026-03-04T23:00:00Z');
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
        ['unknown kind', { id: 'A', kind: 'group', ...ok }, 'kind'],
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

    test('only a reference in from gives missing-start', () => {
        const found = problemOf({ id: 'B', from: 'A.end', effort: '1d' });
        expect(found.code).toBe('missing-start');
        expect(found.ids).toEqual(['B']);
    });

    test('no from at all gives missing-start', () => {
        expect(problemOf({ id: 'B', effort: '1d' }).code).toBe('missing-start');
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
