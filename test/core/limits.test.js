import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { TimeSet } from '../../src/time/time_set.js';
import { State } from '../../src/core/state.js';
import {
    anchorsOf,
    describeLimit,
    isFixed,
    resolveAnchor,
    shiftByGap,
} from '../../src/core/limits.js';

const at = (iso) => Temporal.Instant.from(iso);
const duration = (iso) => Temporal.Duration.from(iso);
const anchor = (overrides = {}) => ({
    ref: 'design',
    edge: 'end',
    side: 'after',
    gap: duration('P1D'),
    gapIn: null,
    ...overrides,
});
const placed = (id, start, end) => ({ id, scheduled: [{ start, end }] });

describe('describeLimit', () => {
    test('writes an anchor as a spec does, or as a label given names', () => {
        const nameOf = () => 'Design';
        expect(describeLimit(anchor(), 'UTC')).toBe('1d after design.end');
        expect(describeLimit(anchor(), 'UTC', nameOf)).toBe(
            '1d after end of Design',
        );
        expect(describeLimit(anchor({ side: 'before' }), 'UTC')).toBe(
            '1d before design.end',
        );
    });

    test('omits a zero gap', () => {
        const limit = anchor({ gap: new Temporal.Duration() });
        expect(describeLimit(limit, 'UTC')).toBe('design.end');
        expect(describeLimit(limit, 'UTC', () => 'Design')).toBe(
            'end of Design',
        );
    });

    test('names the TimeSet of a gap', () => {
        const limit = anchor({ gap: duration('PT8H'), gapIn: 'office' });
        expect(describeLimit(limit, 'UTC')).toBe(
            '8h after design.end in office',
        );
    });

    test('writes a fixed limit as a time', () => {
        expect(describeLimit(at('2026-03-02T00:00:00Z'), 'UTC')).toBe(
            '2026-03-02',
        );
    });
});

describe('isFixed', () => {
    test('is true for an Instant only', () => {
        expect(isFixed(at('2026-03-02T00:00:00Z'))).toBe(true);
        expect(isFixed(anchor())).toBe(false);
    });
});

describe('anchorsOf', () => {
    test('collects the anchors of both edges and sides of all PlannedSlots', () => {
        const fixed = at('2026-03-02T00:00:00Z');
        const edge = (earliest, latest) => ({ earliest, latest });
        const entry = {
            planned: [
                {
                    start: edge([anchor({ ref: 'a', edge: 'end' }), fixed], []),
                    end: edge([], [anchor({ ref: 'b', edge: 'start' })]),
                },
                {
                    start: edge([], []),
                    end: edge([anchor({ ref: 'c', edge: 'end' })], []),
                },
            ],
        };
        expect(anchorsOf(entry)).toEqual([
            { ref: 'a', edge: 'end' },
            { ref: 'b', edge: 'start' },
            { ref: 'c', edge: 'end' },
        ]);
    });
});

describe('resolveAnchor', () => {
    const state = new State({ timeZone: 'UTC' });

    test('adds a calendar gap to the scheduled edge', () => {
        const target = placed(
            'design',
            at('2026-03-01T00:00:00Z'),
            at('2026-03-02T00:00:00Z'),
        );
        expect(resolveAnchor(target, anchor(), state)).toEqual(
            at('2026-03-03T00:00:00Z'),
        );
    });

    test('subtracts the gap of a before anchor from the start', () => {
        const target = placed(
            'design',
            at('2026-03-05T00:00:00Z'),
            at('2026-03-06T00:00:00Z'),
        );
        const limit = anchor({ edge: 'start', side: 'before' });
        expect(resolveAnchor(target, limit, state)).toEqual(
            at('2026-03-04T00:00:00Z'),
        );
    });

    test('counts a gap in a TimeSet as that TimeSet time only', () => {
        const weekdays = TimeSet.weekly(
            Object.fromEntries(
                ['mon', 'tue', 'wed', 'thu', 'fri'].map((d) => [
                    d,
                    [['09:00', '17:00']],
                ]),
            ),
            'UTC',
        );
        const officeState = new State({
            timeZone: 'UTC',
            timeSets: new Map([['office', weekdays]]),
        });
        const friday = at('2026-03-06T17:00:00Z');
        const target = placed('design', at('2026-03-06T09:00:00Z'), friday);
        const limit = anchor({ gap: duration('PT8H'), gapIn: 'office' });

        expect(resolveAnchor(target, limit, officeState)).toEqual(
            at('2026-03-09T17:00:00Z'),
        );
        expect(
            shiftByGap(at('2026-03-09T17:00:00Z'), limit, officeState, -1),
        ).toEqual(at('2026-03-09T09:00:00Z'));
    });

    test('is undefined for an unplaced target', () => {
        expect(
            resolveAnchor({ id: 'design', scheduled: [] }, anchor(), state),
        ).toBeUndefined();
    });
});

describe('shiftByGap', () => {
    const weekdays = TimeSet.weekly(
        Object.fromEntries(
            ['mon', 'tue', 'wed', 'thu', 'fri'].map((d) => [
                d,
                [['09:00', '17:00']],
            ]),
        ),
        'UTC',
    );
    const officeState = new State({
        timeZone: 'UTC',
        timeSets: new Map([
            ['office', weekdays],
            ['never', TimeSet.never],
        ]),
    });
    const saturday = at('2026-03-07T12:00:00Z');

    test('keeps the instant for a zero gap in a TimeSet', () => {
        const limit = anchor({ gap: new Temporal.Duration(), gapIn: 'office' });
        expect(shiftByGap(saturday, limit, officeState, 1)).toEqual(saturday);
    });

    test('counts a gap backwards in a TimeSet', () => {
        const limit = anchor({ gap: duration('PT8H'), gapIn: 'office' });
        expect(shiftByGap(saturday, limit, officeState, -1)).toEqual(
            at('2026-03-06T09:00:00Z'),
        );
    });

    test('is undefined when the TimeSet has too little time', () => {
        const limit = anchor({ gap: duration('PT1H'), gapIn: 'never' });
        expect(shiftByGap(saturday, limit, officeState, 1)).toBeUndefined();
        expect(shiftByGap(saturday, limit, officeState, -1)).toBeUndefined();
    });

    test('is undefined for an unknown TimeSet or a non-exact gap', () => {
        const unknown = anchor({ gapIn: 'holidays' });
        const monthly = anchor({ gap: duration('P1M') });
        expect(shiftByGap(saturday, unknown, officeState, 1)).toBeUndefined();
        expect(shiftByGap(saturday, monthly, officeState, 1)).toBeUndefined();
    });
});
