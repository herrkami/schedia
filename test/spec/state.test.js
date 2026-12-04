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

    test('skips invalid entries and keeps the rest', () => {
        const { entries, problems } = parseState({
            entries: [{ id: 'X' }, a],
        });
        expect(entries.map((e) => e.id)).toEqual(['A']);
        expect(problems).toHaveLength(1);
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
