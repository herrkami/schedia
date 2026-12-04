import { describe, expect, test } from 'vitest';
import { Planner } from '../../src/core/planner.js';
import { State } from '../../src/core/state.js';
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
