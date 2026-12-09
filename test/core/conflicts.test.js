import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { State } from '../../src/core/state.js';
import { schedule } from '../../src/core/scheduler.js';
import { Core } from '../../src/core/core.js';
import { parseEntry } from '../../src/spec/index.js';

const NOW = Temporal.Instant.from('2026-01-01T00:00:00Z');
const at = (iso) => Temporal.Instant.from(iso);
const A = { id: 'A', start: { earliest: '2026-03-02' }, effort: '3d' };
// B's own time holds its start at 03-02; A ends 03-05.
const B = {
    id: 'B',
    start: { earliest: ['2026-03-02', 'A.end'], latest: '2026-03-02' },
    effort: '1d',
};

function setup(specs, conflicts) {
    const state = new State({ now: NOW });
    if (conflicts) state.conflicts = conflicts;
    state.replaceAll(specs.map((spec) => parseEntry(spec, 'UTC').entry));
    const { problems } = schedule(state);
    const startOf = (id) => state.entry(id).scheduled[0].start;
    return { state, problems, startOf };
}
const codes = (problems) => problems.map(({ code }) => code);

describe('conflicts', () => {
    test('resolve: the dependency wins, B moves after A and is late', () => {
        const { problems, startOf } = setup([A, B]);
        expect(startOf('B')).toEqual(at('2026-03-05T00:00Z'));
        expect(codes(problems)).toContain('late');
    });

    test('flag: B keeps its own time and the dependency gives way', () => {
        const { state, problems, startOf } = setup([A, B], 'flag');
        expect(startOf('B')).toEqual(at('2026-03-02T00:00Z'));
        const dependency = state.entry('B').planned[0].start.earliest[1];
        expect(problems).toEqual([
            expect.objectContaining({
                code: 'dropped-dependency',
                ids: ['B', 'A'],
                edge: 'start',
                limit: dependency,
            }),
        ]);
    });

    test('flag: an edge without own times still follows its dependency', () => {
        const C = { id: 'C', start: { earliest: 'A.end' }, effort: '1d' };
        const { problems, startOf } = setup([A, C], 'flag');
        expect(startOf('C')).toEqual(at('2026-03-05T00:00Z'));
        expect(problems).toEqual([]);
    });

    test('flag: own times count through the effort', () => {
        // B's own end time leaves its start at most 03-03.
        const D = {
            id: 'D',
            start: { earliest: 'A.end' },
            end: { latest: '2026-03-04' },
            effort: '1d',
        };
        const resolved = setup([A, D]);
        expect(codes(resolved.problems)).toContain('late');
        const flagged = setup([A, D], 'flag');
        expect(codes(flagged.problems)).toEqual(['dropped-dependency']);
        expect(flagged.state.entry('D').scheduled[0].end).toEqual(
            at('2026-03-04T00:00Z'),
        );
    });

    test('flag: a latest dependency before the own earliest time gives way', () => {
        const L = { id: 'L', start: { earliest: '2026-03-10' }, effort: '1d' };
        const E = {
            id: 'E',
            start: { earliest: '2026-03-12' },
            end: { latest: 'L.start' },
            effort: '1d',
        };
        const { problems, startOf } = setup([L, E], 'flag');
        expect(startOf('E')).toEqual(at('2026-03-12T00:00Z'));
        expect(problems).toEqual([
            expect.objectContaining({
                code: 'dropped-dependency',
                ids: ['E', 'L'],
                edge: 'end',
            }),
        ]);
    });

    test('a copy keeps the mode', () => {
        const { state } = setup([A], 'flag');
        expect(state.copy().conflicts).toBe('flag');
    });
});

describe('Core#setConflicts', () => {
    const load = (specs) => {
        const core = new Core({ now: NOW });
        core.load({
            entries: specs.map((spec) => parseEntry(spec, 'UTC').entry),
        });
        return core;
    };

    test('reschedules; any value but flag is resolve', () => {
        const core = load([A, B]);
        core.setConflicts('flag');
        expect(codes(core.problems)).toEqual(['dropped-dependency']);
        core.setConflicts('bogus');
        expect(core.state.conflicts).toBe('resolve');
        expect(codes(core.problems)).toContain('late');
    });

    test('a move of the anchor stops where the dependency would give way', () => {
        const F = {
            id: 'F',
            start: { earliest: ['A.end', '2026-03-06'], latest: '2026-03-06' },
            effort: '1d',
        };
        const core = load([A, F]);
        core.setConflicts('flag');
        expect(core.problems).toEqual([]);
        const preview = core.preview({
            type: 'move',
            id: 'A',
            from: at('2026-03-07T00:00Z'),
        });
        expect(preview.refusal.cause.instant).toEqual(at('2026-03-06T00:00Z'));
    });

    test('a time edit that makes a dependency give way is not refused', () => {
        const C = { id: 'C', start: { earliest: 'A.end' }, effort: '1d' };
        const core = load([A, C]);
        core.setConflicts('flag');
        const edit = {
            type: 'time',
            id: 'C',
            edge: 'end',
            instant: at('2026-03-05T00:00Z'),
        };
        // C's own end time leaves its start at most 03-04: the dependency
        // gives way.
        expect(core.preview(edit).refusal).toBeNull();
        core.request(edit);
        expect(core.problems.map(({ code }) => code)).toContain(
            'dropped-dependency',
        );
    });
});
