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

    test('an offset in an unknown TimeSet is rejected', () => {
        const offset = { duration: '1h', in: 'office' };
        const { rejection } = parseEdit(
            {
                type: 'add',
                entry: {
                    id: 'B',
                    effort: '1d',
                    start: { earliest: { after: 'A.end', offset } },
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
        ['move from', { type: 'move', from: 'soon' }, 'from'],
        ['move from number', { type: 'move', from: 5 }, 'from'],
        ['resize from', { type: 'resize', from: 'A.end' }, 'from'],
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

    test('an effort with a calendar unit is invalid-spec on update', () => {
        const { rejection } = parseEdit(
            { type: 'update', id: 'A', entry: { effort: '1mo' } },
            stateWith(A),
        );
        expect(rejection.code).toBe('invalid-spec');
    });
});

describe('parseEdit offset', () => {
    const entries = [
        A,
        { id: 'B', start: { earliest: '1d after A.end' }, effort: '1d' },
    ];
    const offsetEdit = (extra) => ({
        type: 'offset',
        id: 'B',
        edge: 'start',
        list: 'earliest',
        ref: 'A.end',
        side: 'after',
        offset: '2d',
        ...extra,
    });

    test('a duration string and a ref string are parsed and granted', () => {
        const core = new Core({ now: NOW, timeZone: tz });
        core.load({
            timeZone: tz,
            entries: entries.map((spec) => parseEntry(spec, tz).entry),
        });
        const { edit } = parseEdit(offsetEdit(), core.state);
        expect(edit.offset.toString()).toBe('P2D');
        expect(edit.ref).toEqual({ id: 'A', edge: 'end' });
        expect(core.request(edit).granted).toBe(true);
        expect(formatEntry(core.state.entry('B'), tz).start).toEqual({
            earliest: '2d after A.end',
        });
    });

    test('an unparseable offset or ref is invalid-spec', () => {
        const state = stateWith(...entries);
        for (const extra of [{ offset: 'soon' }, { ref: 'A' }]) {
            expect(parseEdit(offsetEdit(extra), state).rejection.code).toBe(
                'invalid-spec',
            );
        }
    });
});

describe('parseEdit wiring', () => {
    test('ref and to strings are parsed into { id, edge }', () => {
        const state = stateWith(A);
        const { edit } = parseEdit(
            {
                type: 'rewire',
                id: 'B',
                edge: 'start',
                list: 'earliest',
                ref: 'A.end',
                side: 'after',
                to: { head: 'C.start', tail: 'A.start' },
            },
            state,
        );
        expect(edit.ref).toEqual({ id: 'A', edge: 'end' });
        expect(edit.to).toEqual({
            head: { id: 'C', edge: 'start' },
            tail: { id: 'A', edge: 'start' },
        });
    });

    test('an unparseable ref or to is invalid-spec', () => {
        const state = stateWith(A);
        for (const edit of [
            { type: 'depend', id: 'B', edge: 'start', ref: 'A' },
            {
                type: 'rewire',
                id: 'B',
                ref: 'A.end',
                to: { head: 'C', tail: 'A.end' },
            },
        ]) {
            expect(parseEdit(edit, state).rejection.code).toBe('invalid-spec');
        }
    });
});

describe('parseEdit time', () => {
    test('a time string is parsed into the instant', () => {
        const state = stateWith(A);
        const { edit } = parseEdit(
            { type: 'time', id: 'A', edge: 'start', instant: '2026-03-05' },
            state,
        );
        expect(edit.instant).toBeInstanceOf(Temporal.Instant);
    });

    test('an unparseable instant is invalid-spec', () => {
        const state = stateWith(A);
        expect(
            parseEdit(
                { type: 'time', id: 'A', edge: 'start', instant: 'soon' },
                state,
            ).rejection.code,
        ).toBe('invalid-spec');
    });
});
