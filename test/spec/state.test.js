import { describe, expect, test } from 'vitest';
import { State } from '../../src/core/state.js';
import { formatState, parseState } from '../../src/spec/state.js';

const a = { id: 'A', start: { earliest: '2026-03-02' }, effort: '3d' };
const b = {
    id: 'B',
    start: { earliest: ['2026-03-05', 'A.end'] },
    effort: '5d',
};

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
        const zero = {
            id: 'Z',
            start: { earliest: '2026-03-02' },
            effort: '0d',
        };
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

describe('parseState offsets', () => {
    const office = { weekly: { mon: [['09:00', '17:00']] } };
    const offsetIn = (timeSet) => ({
        id: 'G',
        effort: '1d',
        start: {
            earliest: {
                after: 'A.end',
                offset: { duration: '2h', in: timeSet },
            },
        },
    });

    test('an offset in a known TimeSet is kept', () => {
        const { entries, problems } = parseState({
            timeSets: { office },
            entries: [a, offsetIn('office')],
        });
        expect(problems).toEqual([]);
        expect(entries[1].planned[0].start.earliest[0].offsetIn).toBe('office');
    });

    test('an offset in an unknown TimeSet skips the entry', () => {
        const { entries, problems } = parseState({
            timeSets: { office },
            entries: [a, offsetIn('lab')],
        });
        expect(entries.map((e) => e.id)).toEqual(['A']);
        expect(problems).toEqual([
            expect.objectContaining({ code: 'unknown-time-set', ids: ['G'] }),
        ]);
        expect(problems[0].message).toContain('lab');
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

    // The entries of the demo charts in index.html, with fixed dates.
    test.each([
        [
            'entries',
            [
                {
                    id: 'design',
                    start: { earliest: '2026-12-05' },
                    effort: '3d',
                },
                {
                    id: 'content',
                    start: { earliest: '1d after design.end' },
                    effort: '2d',
                },
                {
                    id: 'launch',
                    kind: 'milestone',
                    start: { earliest: '1d after content.end' },
                },
                {
                    id: 'site',
                    kind: 'group',
                    start: { at: 'design.start' },
                    end: { at: 'launch.end' },
                },
            ],
        ],
        [
            'availability',
            [
                {
                    id: 'build',
                    start: { earliest: '2026-12-04' },
                    effort: '20h',
                },
                { id: 'test', start: { earliest: 'build.end' }, effort: '16h' },
                { id: 'ship', start: { earliest: 'test.end' }, effort: '6h' },
            ],
        ],
        [
            'slack',
            [
                { id: 'A', start: { earliest: '2026-12-07' }, effort: '2d' },
                {
                    id: 'B',
                    start: { earliest: 'A.end' },
                    end: { latest: 'M.start' },
                    effort: '3d',
                },
                {
                    id: 'C',
                    start: { earliest: 'A.end' },
                    end: { latest: 'M.start' },
                    effort: '5d',
                },
                {
                    id: 'D',
                    start: { earliest: 'A.end' },
                    end: { latest: '2d after A.end' },
                    effort: '3d',
                },
                { id: 'M', kind: 'milestone', end: { latest: '2026-12-14' } },
            ],
        ],
        [
            'progress',
            [
                {
                    id: 'half',
                    start: { earliest: '2026-12-04' },
                    effort: '4d',
                    progress: 50,
                },
                {
                    id: 'late-start',
                    start: { earliest: '2026-12-04' },
                    effort: '2d',
                },
                {
                    id: 'next',
                    start: { earliest: ['half.end', 'late-start.end'] },
                    effort: '1d',
                },
            ],
        ],
        [
            'dragging',
            [
                {
                    id: 'draft',
                    start: { earliest: '2026-12-07' },
                    effort: '2d',
                },
                {
                    id: 'review',
                    start: { earliest: 'draft.end' },
                    effort: '2d',
                },
                {
                    id: 'publish',
                    start: { earliest: 'review.end' },
                    effort: '1d',
                },
            ],
        ],
    ])('round-trips the %s demo', (_, entries) => {
        expect(roundTrip({ entries })).toEqual({ entries });
    });
});
