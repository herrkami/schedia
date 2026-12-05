import { describe, expect, test } from 'vitest';
import { State } from '../../src/core/state.js';
import { formatState, parseState } from '../../src/spec/state.js';
import { Temporal } from '../../src/time/temporal_utils.js';
import { TimeSet } from '../../src/time/time_set.js';

const at = (iso) => Temporal.Instant.from(iso);
const codes = (problems) => problems.map((p) => p.code);

const spec = {
    timeZone: 'Europe/Berlin',
    timeSets: {
        office: { weekly: { mon: [['09:00', '17:00']] } },
        holidays: { intervals: [['2026-12-24', '2026-12-27']] },
        workable: { difference: ['office', 'holidays'] },
    },
    availability: 'workable',
    entries: [],
};

describe('time sets in the state spec', () => {
    test('round trip', () => {
        const parsed = parseState(spec);
        expect(parsed.problems).toEqual([]);
        expect(formatState(new State(parsed))).toEqual(spec);
    });

    test('availability resolves to the named TimeSet', () => {
        const { timeSets, availability } = parseState(spec);
        expect(availability).toBe(timeSets.get('workable'));
    });

    test('default availability is always and nothing is exported', () => {
        const parsed = parseState({ entries: [] });
        expect(parsed.availability).toBe(TimeSet.always);
        expect(parsed.timeSets.size).toBe(0);
        expect(formatState(new State(parsed))).toEqual({ entries: [] });
    });

    test('intervals are read in the state time zone, ends are exclusive', () => {
        const { timeSets } = parseState(spec);
        const [holiday] = timeSets
            .get('holidays')
            .intervals(at('2026-12-01T00:00Z'), at('2027-01-01T00:00Z'));
        expect(holiday.start.toString()).toBe('2026-12-23T23:00:00Z');
        expect(holiday.end.toString()).toBe('2026-12-26T23:00:00Z');
    });

    test('a time zone of its own applies to the TimeSetSpec', () => {
        const { timeSets, problems } = parseState({
            timeZone: 'UTC',
            timeSets: {
                a: {
                    intervals: [['2026-01-01', '2026-01-02']],
                    timeZone: 'Asia/Tokyo',
                },
            },
        });
        expect(problems).toEqual([]);
        const [interval] = timeSets
            .get('a')
            .intervals(at('2025-12-01T00:00Z'), at('2026-02-01T00:00Z'));
        expect(interval.start.toString()).toBe('2025-12-31T15:00:00Z');
    });

    test('a weekly time zone differing from the state is exported', () => {
        const input = {
            timeSets: {
                w: {
                    weekly: { tue: [['08:00', '12:00']] },
                    timeZone: 'Asia/Tokyo',
                },
            },
            entries: [],
        };
        const parsed = parseState(input);
        expect(parsed.problems).toEqual([]);
        expect(formatState(new State(parsed))).toEqual(input);
    });

    test('operands are written by id, unnamed ones inline', () => {
        const input = {
            timeSets: { a: { intervals: [['2026-01-01', '2026-01-02']] } },
            availability: {
                union: [
                    'a',
                    { weekly: { mon: [['09:00', '10:00']] } },
                    'never',
                ],
            },
            entries: [],
        };
        const parsed = parseState(input);
        expect(parsed.problems).toEqual([]);
        expect(formatState(new State(parsed))).toEqual(input);
    });

    test('intersection and an inline difference round trip', () => {
        const input = {
            timeSets: {
                a: { intervals: [['2026-01-01', '2026-01-05']] },
                b: { intervals: [['2026-01-03', '2026-01-08']] },
                both: { intersection: ['a', 'b'] },
            },
            availability: {
                difference: [
                    'both',
                    { intervals: [['2026-01-04', '2026-01-05']] },
                ],
            },
            entries: [],
        };
        const parsed = parseState(input);
        expect(parsed.problems).toEqual([]);
        expect(formatState(new State(parsed))).toEqual(input);
    });

    test('an inline weekly availability keeps a zone different from the state', () => {
        const input = {
            timeZone: 'Europe/Berlin',
            availability: {
                weekly: { mon: [['09:00', '17:00']] },
                timeZone: 'America/New_York',
            },
            entries: [],
        };
        const parsed = parseState(input);
        expect(parsed.problems).toEqual([]);
        expect(formatState(new State(parsed))).toEqual(input);
    });

    test('unknown id', () => {
        const { problems, timeSets } = parseState({
            timeSets: { a: { union: ['nope'] } },
        });
        expect(codes(problems)).toEqual(['unknown-time-set']);
        expect(problems[0].ids).toEqual(['a', 'nope']);
        expect(timeSets.has('a')).toBe(false);
    });

    test('a TimeSet using a broken one is dropped with its own problem', () => {
        const { problems, timeSets } = parseState({
            timeSets: {
                bad: { weekly: { xyz: [] } },
                user: { union: ['bad'] },
                fine: { intervals: [] },
            },
        });
        expect(codes(problems)).toEqual(['invalid-spec', 'unknown-time-set']);
        expect(problems[1].ids).toEqual(['user', 'bad']);
        expect([...timeSets.keys()]).toEqual(['fine']);
    });

    test('cycle', () => {
        const { problems } = parseState({
            timeSets: { a: { union: ['b'] }, b: { union: ['a'] } },
        });
        expect(codes(problems)).toEqual(['time-set-cycle']);
        expect(problems[0].ids.sort()).toEqual(['a', 'b']);
    });

    test('a self reference is a cycle', () => {
        const { problems } = parseState({ timeSets: { a: { union: ['a'] } } });
        expect(codes(problems)).toEqual(['time-set-cycle']);
        expect(problems[0].ids).toEqual(['a']);
    });

    test('a user of a cycle is dropped with its own problem', () => {
        const { problems, timeSets } = parseState({
            timeSets: {
                user: { union: ['a'] },
                a: { union: ['b'] },
                b: { union: ['a'] },
            },
        });
        expect(codes(problems)).toEqual(['time-set-cycle', 'unknown-time-set']);
        expect(timeSets.size).toBe(0);
    });

    test('broken availability falls back to always', () => {
        const parsed = parseState({ availability: 'nope' });
        expect(parsed.availability).toBe(TimeSet.always);
        expect(codes(parsed.problems)).toEqual(['unknown-time-set']);
        expect(parsed.problems[0].ids).toEqual(['nope']);
    });

    test('availability naming a dropped TimeSet falls back to always', () => {
        const parsed = parseState({
            timeSets: { a: {} },
            availability: 'a',
        });
        expect(parsed.availability).toBe(TimeSet.always);
        expect(codes(parsed.problems)).toEqual([
            'invalid-spec',
            'unknown-time-set',
        ]);
    });

    test('always and never are reserved names', () => {
        const { problems, timeSets } = parseState({
            timeSets: { always: { intervals: [] }, never: { intervals: [] } },
        });
        expect(codes(problems)).toEqual(['invalid-spec', 'invalid-spec']);
        expect(timeSets.size).toBe(0);
    });

    test('always and never work as refs', () => {
        const parsed = parseState({ availability: 'never' });
        expect(parsed.availability).toBe(TimeSet.never);
        expect(formatState(new State(parsed)).availability).toBe('never');
    });

    test('timeSets must be an object', () => {
        expect(codes(parseState({ timeSets: [] }).problems)).toEqual([
            'invalid-spec',
        ]);
    });

    test('malformed TimeSetSpecs are invalid-spec', () => {
        for (const bad of [
            {},
            null,
            { weekly: { xyz: [] } },
            { weekly: {}, timeZone: 'Nope/Zone' },
            { intervals: [['2026-01-02', '2026-01-01']] },
            { intervals: [['x', '2026-01-01']] },
            { intervals: [['2026-01-01']] },
            { union: [], intersection: [] },
            { union: [] },
            { union: ['always'], timeZone: 'UTC' },
            { difference: ['always'] },
            { difference: 'always' },
            { union: [5] },
        ]) {
            expect(parseState({ timeSets: { a: bad } }).problems[0].code).toBe(
                'invalid-spec',
            );
        }
    });
});
