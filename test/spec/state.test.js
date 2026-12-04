import { describe, expect, test } from 'vitest';
import { State } from '../../src/core/state.js';
import { formatState, parseState } from '../../src/spec/state.js';

const a = { id: 'A', from: '2026-03-02', effort: '3d' };
const b = { id: 'B', from: ['2026-03-05', 'A.end'], effort: '5d' };

describe('parseState', () => {
    test('defaults the time zone to UTC', () => {
        expect(parseState({ entries: [a] }).timeZone).toBe('UTC');
    });

    test('a duplicate id gives a problem for the later entry', () => {
        const { entries, problems } = parseState({ entries: [a, a] });
        expect(entries).toHaveLength(1);
        expect(problems).toHaveLength(1);
        expect(problems[0]).toMatchObject({ code: 'invalid-spec', ids: ['A'] });
    });

    test('skips an entry with a non-positive effort', () => {
        const zero = { id: 'Z', from: '2026-03-02', effort: '0d' };
        const { entries, problems } = parseState({ entries: [zero, a] });
        expect(entries.map((e) => e.id)).toEqual(['A']);
        expect(problems).toEqual([
            expect.objectContaining({ code: 'invalid-spec', ids: ['Z'] }),
        ]);
    });

    test('skips invalid entries and keeps the rest', () => {
        const { entries, problems } = parseState({
            entries: [{ id: 'X' }, a],
        });
        expect(entries.map((e) => e.id)).toEqual(['A']);
        expect(problems).toHaveLength(1);
    });
});

describe('parseState problems', () => {
    test.each([null, undefined, 5, 'x'])('non-object spec %s', (spec) => {
        const result = parseState(spec);
        expect(result.entries).toEqual([]);
        expect(result.timeZone).toBe('UTC');
        expect(result.problems).toEqual([
            expect.objectContaining({ code: 'invalid-spec', ids: [] }),
        ]);
    });

    test('invalid time zone is reported and falls back to UTC', () => {
        const result = parseState({ timeZone: 'Mars/Base', entries: [a] });
        expect(result.timeZone).toBe('UTC');
        expect(result.entries).toHaveLength(1);
        expect(result.problems).toHaveLength(1);
        expect(result.problems[0].code).toBe('invalid-spec');
        expect(result.problems[0].message).toContain('timeZone');
    });
});

describe('parseState entries', () => {
    test.each([{}, 'x', 5, null])('non-list entries %j', (entries) => {
        const result = parseState({ entries });
        expect(result.entries).toEqual([]);
        expect(result.problems).toEqual([
            expect.objectContaining({ code: 'invalid-spec', ids: [] }),
        ]);
        expect(result.problems[0].message).toContain('entries');
    });

    test('missing entries is an empty state', () => {
        expect(parseState({})).toMatchObject({ entries: [], problems: [] });
    });
});

describe('formatState', () => {
    function roundTrip(spec) {
        const { timeZone, entries } = parseState(spec);
        const state = new State({ timeZone });
        state.replaceAll(entries);
        return formatState(state);
    }

    test('round-trips a UTC spec without timeZone', () => {
        const spec = { entries: [a, b] };
        expect(roundTrip(spec)).toEqual(spec);
    });

    test('writes a non-UTC time zone', () => {
        const spec = { timeZone: 'Europe/Berlin', entries: [a, b] };
        expect(roundTrip(spec)).toEqual(spec);
    });
});
