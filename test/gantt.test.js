import { describe, expect, test } from 'vitest';
import { parseEdit } from '../src/gantt.js';
import { State } from '../src/core/index.js';
import { formatEntry, parseEntry } from '../src/spec/index.js';
import { Temporal } from '../src/time/temporal_utils.js';

const tz = 'Europe/Berlin';

function stateWith(...specs) {
    const state = new State({ timeZone: tz });
    state.replaceAll(specs.map((spec) => parseEntry(spec, tz).entry));
    return state;
}

const A = { id: 'A', name: 'Design', from: '2026-03-02', effort: '2d' };

describe('parseEdit', () => {
    test('add parses its EntrySpec in the state time zone', () => {
        const parsed = parseEdit(
            {
                type: 'add',
                entry: { id: 'B', from: ['2026-03-01', 'A.end'], effort: '1d' },
            },
            stateWith(A),
        ).edit;
        expect(parsed.type).toBe('add');
        expect(parsed.entry.planned[0].effort.toString()).toBe('P1D');
        expect(
            parsed.entry.planned[0].from[0].equals(
                Temporal.Instant.from('2026-02-28T23:00:00Z'),
            ),
        ).toBe(true);
    });

    test('a parse problem becomes an invalid-spec rejection', () => {
        const { rejection } = parseEdit(
            { type: 'add', entry: { id: 'B', from: '2026-03-01' } },
            stateWith(A),
        );
        expect(rejection.code).toBe('invalid-spec');
        expect(rejection.ids).toEqual(['B']);
        expect(rejection.message).toMatch(/effort/);
    });

    test('a missing start is reported as invalid-spec too', () => {
        const { rejection } = parseEdit(
            { type: 'add', entry: { id: 'B', from: 'A.end', effort: '1d' } },
            stateWith(A),
        );
        expect(rejection.code).toBe('invalid-spec');
        expect(rejection.ids).toEqual(['B']);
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

    test('update with planned replaces the shorthand slot', () => {
        const { edit } = parseEdit(
            {
                type: 'update',
                id: 'A',
                entry: {
                    planned: [{ effort: '1d', from: '2026-03-05' }],
                },
            },
            stateWith(A),
        );
        expect(formatEntry(edit.entry, tz)).toEqual({
            id: 'A',
            name: 'Design',
            effort: '1d',
            from: '2026-03-05',
        });
    });

    test('update of an unknown entry is left to the core', () => {
        const edit = { type: 'update', id: 'X', entry: { name: 'x' } };
        expect(parseEdit(edit, stateWith(A))).toEqual({
            edit: { type: 'update', id: 'X' },
        });
    });

    test('edits without an EntrySpec pass through unchanged', () => {
        const edit = { type: 'progress', id: 'A', progress: 30 };
        expect(parseEdit(edit, stateWith(A)).edit).toBe(edit);
    });
});
