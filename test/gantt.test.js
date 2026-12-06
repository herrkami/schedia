import { describe, expect, test } from 'vitest';
import { parseEdit } from '../src/gantt.js';
import { Core, State } from '../src/core/index.js';
import { formatEntry, parseEntry } from '../src/spec/index.js';
import { Temporal } from '../src/time/temporal_utils.js';

// Before every test date.
const NOW = Temporal.Instant.from('2026-01-01T00:00:00Z');

const tz = 'Europe/Berlin';

function stateWith(...specs) {
    const state = new State({ timeZone: tz });
    state.replaceAll(specs.map((spec) => parseEntry(spec, tz).entry));
    return state;
}

const A = {
    id: 'A',
    name: 'Design',
    start: { earliest: '2026-03-02' },
    effort: '2d',
};

describe('parseEdit', () => {
    test('add parses its EntrySpec in the state time zone', () => {
        const parsed = parseEdit(
            {
                type: 'add',
                entry: {
                    id: 'B',
                    start: { earliest: ['2026-03-01', 'A.end'] },
                    effort: '1d',
                },
            },
            stateWith(A),
        ).edit;
        expect(parsed.type).toBe('add');
        expect(parsed.entry.planned[0].effort.toString()).toBe('P1D');
        expect(
            parsed.entry.planned[0].start.earliest[0].equals(
                Temporal.Instant.from('2026-02-28T23:00:00Z'),
            ),
        ).toBe(true);
    });

    test('a parse problem becomes an invalid-spec rejection', () => {
        const { rejection } = parseEdit(
            {
                type: 'add',
                entry: { id: 'B', start: { earliest: '2026-03-01' } },
            },
            stateWith(A),
        );
        expect(rejection.code).toBe('invalid-spec');
        expect(rejection.ids).toEqual(['B']);
        expect(rejection.message).toMatch(/effort/);
    });

    test('a missing limit is reported as invalid-spec too', () => {
        const { rejection } = parseEdit(
            { type: 'add', entry: { id: 'B', effort: '1d' } },
            stateWith(A),
        );
        expect(rejection.code).toBe('invalid-spec');
        expect(rejection.ids).toEqual(['B']);
    });

    test('a gap in an unknown TimeSet is rejected', () => {
        const gap = { duration: '1h', in: 'office' };
        const { rejection } = parseEdit(
            {
                type: 'add',
                entry: {
                    id: 'B',
                    effort: '1d',
                    start: { earliest: { after: 'A.end', gap } },
                },
            },
            stateWith(A),
        );
        expect(rejection).toMatchObject({
            code: 'unknown-time-set',
            ids: ['B'],
        });
    });

    test('update merges a partial EntrySpec onto the current entry', () => {
        const { edit } = parseEdit(
            { type: 'update', id: 'A', entry: { effort: '3d', progress: 50 } },
            stateWith(A),
        );
        expect(formatEntry(edit.entry, tz)).toEqual({
            ...A,
            effort: '3d',
            progress: 50,
        });
    });

    test('update keeps the id of the updated entry', () => {
        const { edit } = parseEdit(
            { type: 'update', id: 'A', entry: { id: 'Z', name: 'Renamed' } },
            stateWith(A),
        );
        expect(edit.entry.id).toBe('A');
        expect(edit.entry.name).toBe('Renamed');
    });

    test('update with planned replaces the shorthand PlannedSlot', () => {
        const { edit } = parseEdit(
            {
                type: 'update',
                id: 'A',
                entry: {
                    planned: [
                        { effort: '1d', start: { earliest: '2026-03-05' } },
                    ],
                },
            },
            stateWith(A),
        );
        expect(formatEntry(edit.entry, tz)).toEqual({
            id: 'A',
            name: 'Design',
            effort: '1d',
            start: { earliest: '2026-03-05' },
        });
    });

    test('update of an unknown entry is left to the core', () => {
        const edit = { type: 'update', id: 'X', entry: { name: 'x' } };
        expect(parseEdit(edit, stateWith(A))).toEqual({
            edit: { type: 'update', id: 'X' },
        });
    });

    test('edits without values to parse pass through unchanged', () => {
        for (const edit of [
            { type: 'progress', id: 'A', progress: 30 },
            { type: 'remove', id: 'A' },
        ]) {
            expect(parseEdit(edit, stateWith(A)).edit).toBe(edit);
        }
    });
});

describe('parseEdit values', () => {
    const at = (iso) => Temporal.Instant.from(iso);
    const parse = (edit) => parseEdit({ id: 'A', ...edit }, stateWith(A));

    test.each([
        ['a spec date', '2026-03-04'],
        ['a plain date', Temporal.PlainDate.from('2026-03-04')],
        ['an instant', at('2026-03-03T23:00:00Z')],
    ])('move from %s is read in the state time zone', (_, from) => {
        const { edit } = parse({ type: 'move', from });
        expect(edit.from.equals(at('2026-03-03T23:00:00Z'))).toBe(true);
    });

    test.each([
        ['a short string', '2d'],
        ['an ISO string', 'P2D'],
        ['a Duration', Temporal.Duration.from('P2D')],
    ])('resize effort from %s becomes a Duration', (_, effort) => {
        const { edit } = parse({ type: 'resize', effort });
        expect(edit.effort).toBeInstanceOf(Temporal.Duration);
        expect(edit.effort.toString()).toBe('P2D');
        expect(edit.from).toBeUndefined();
    });

    test('resize parses from and effort together', () => {
        const { edit } = parse({
            type: 'resize',
            from: '2026-03-04',
            effort: '1d',
        });
        expect(edit.from.equals(at('2026-03-03T23:00:00Z'))).toBe(true);
        expect(edit.effort.toString()).toBe('P1D');
    });

    test.each([
        ['move from', { type: 'move', from: 'soon' }, 'from'],
        ['move from number', { type: 'move', from: 5 }, 'from'],
        ['resize from', { type: 'resize', from: 'A.end' }, 'from'],
        ['resize effort', { type: 'resize', effort: 'soon' }, 'effort'],
        ['resize effort number', { type: 'resize', effort: 2 }, 'effort'],
        ['progress NaN', { type: 'progress', progress: NaN }, 'progress'],
        ['progress string', { type: 'progress', progress: '30' }, 'progress'],
        [
            'progress infinite',
            { type: 'progress', progress: Infinity },
            'progress',
        ],
    ])('an invalid %s is an invalid-spec rejection', (_, edit, field) => {
        const { rejection } = parse(edit);
        expect(rejection).toMatchObject({ code: 'invalid-spec', ids: ['A'] });
        expect(rejection.message).toContain(field);
    });

    test('missing values are left to the core', () => {
        const edit = { type: 'move', id: 'A' };
        expect(parseEdit(edit, stateWith(A)).edit).toBe(edit);
    });
});

describe('parseEdit resize end', () => {
    const at = (iso) => Temporal.Instant.from(iso);

    test('a resize end string is granted through the core and measured', () => {
        const core = new Core({ now: NOW, timeZone: tz });
        core.load({ timeZone: tz, entries: [parseEntry(A, tz).entry] });
        const { edit } = parseEdit(
            { type: 'resize', id: 'A', end: '2026-03-31' },
            core.state,
        );
        expect(edit.end.equals(at('2026-03-30T22:00:00Z'))).toBe(true);
        expect(core.request(edit).granted).toBe(true);
        const expected = core.state.availability.measure(
            at('2026-03-01T23:00:00Z'),
            at('2026-03-30T22:00:00Z'),
        );
        expect(core.state.entry('A').planned[0].effort.toString()).toBe(
            expected.toString(),
        );
    });

    test('an unparsable resize end is invalid-spec', () => {
        const { rejection } = parseEdit(
            { type: 'resize', id: 'A', end: 'soon' },
            stateWith(A),
        );
        expect(rejection).toMatchObject({ code: 'invalid-spec', ids: ['A'] });
        expect(rejection.message).toContain('end');
    });

    test.each(['move', 'resize', 'update'])(
        'an effort with a calendar unit is invalid-spec on %s',
        (type) => {
            const { rejection } = parseEdit(
                { type, id: 'A', effort: '1mo', entry: { effort: '1mo' } },
                stateWith(A),
            );
            expect(rejection.code).toBe('invalid-spec');
        },
    );
});
