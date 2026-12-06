import { describe, expect, test } from 'vitest';
import {
    isCritical,
    lateLimitEdge,
    lateLimitLabel,
    lateHint,
    lateLabel,
    lateOf,
    overdueEffortHint,
    overdueEffortLabel,
    slackHint,
    slackLabel,
    slackLine,
} from '../../src/render/slack.js';
import { Temporal } from '../../src/time/temporal_utils.js';

const at = (iso) => Temporal.Instant.from(iso);
const names = { M: 'Delivery', C: 'Cover' };
const nameOf = (id) => names[id] ?? id;
const hours = (h) => Temporal.Duration.from({ hours: h });
const toX = (instant) => instant.epochMilliseconds / 3_600_000;

const windowWith = (endLatest, latestCause = null) => ({
    start: {
        earliest: null,
        latest: null,
        earliestCause: null,
        latestCause: null,
    },
    end: {
        earliest: null,
        latest: endLatest,
        earliestCause: null,
        latestCause,
    },
});

const state = {};

const entryWith = ({ endLatest = null, latestCause = null } = {}) => ({
    planned: [],
    scheduled: [
        {
            planned: 0,
            start: at('2026-03-02T00:00Z'),
            end: at('2026-03-02T04:00Z'),
        },
        {
            planned: 0,
            start: at('2026-03-03T00:00Z'),
            end: at('2026-03-03T04:00Z'),
        },
    ],
    window: windowWith(endLatest, latestCause),
});

describe('slackLine', () => {
    test('runs from the last ScheduledSlot end to the latest end for positive slack', () => {
        const entry = entryWith({ endLatest: at('2026-03-03T10:00Z') });
        expect(slackLine(entry, hours(6), toX)).toEqual({
            x1: toX(at('2026-03-03T04:00Z')),
            x2: toX(at('2026-03-03T10:00Z')),
        });
    });

    test('is null for zero, negative or null slack', () => {
        const entry = entryWith({ endLatest: at('2026-03-03T04:00Z') });
        for (const later of [hours(0), hours(-2), null])
            expect(slackLine(entry, later, toX)).toBe(null);
    });

    test('is null without a latest end after the end', () => {
        expect(slackLine(entryWith(), hours(6), toX)).toBe(null);
        expect(
            slackLine(
                entryWith({ endLatest: at('2026-03-03T04:00Z') }),
                hours(6),
                toX,
            ),
        ).toBe(null);
        expect(slackLine({ ...entryWith(), window: null }, hours(6), toX)).toBe(
            null,
        );
    });
});

describe('isCritical', () => {
    test('holds for zero and negative slack only', () => {
        expect(isCritical(hours(0))).toBe(true);
        expect(isCritical(hours(-1))).toBe(true);
        expect(isCritical(hours(1))).toBe(false);
        expect(isCritical(null)).toBe(false);
    });
});

describe('lateOf', () => {
    test('is the latest end when the last ScheduledSlot ends after it', () => {
        const endLatest = at('2026-03-03T01:00Z');
        const latestCause = { id: 'C', edge: 'start' };
        expect(lateOf(state, entryWith({ endLatest, latestCause }))).toEqual({
            from: endLatest,
            cause: latestCause,
        });
    });

    test('is null when the entry ends by the latest end or has none', () => {
        for (const endLatest of [at('2026-03-03T04:00Z'), null])
            expect(lateOf(state, entryWith({ endLatest }))).toBe(null);
        expect(lateOf(state, { ...entryWith(), window: null })).toBe(null);
    });

    const withOwnLatest = (limits, window) => ({
        ...window,
        planned: [{ id: 0, start: { latest: [] }, end: { latest: limits } }],
    });

    test('is the missed own limit when the window has no latest end', () => {
        const limit = at('2026-03-03T01:00Z');
        expect(lateOf(state, withOwnLatest([limit], entryWith()))).toEqual({
            from: limit,
            cause: { instant: limit, limit },
        });
    });

    test('is the earlier of the window latest end and a missed own limit', () => {
        const latestCause = { id: 'C', edge: 'start' };
        const own = at('2026-03-03T01:00Z');
        const earlierWindow = entryWith({
            endLatest: at('2026-03-02T22:00Z'),
            latestCause,
        });
        expect(lateOf(state, withOwnLatest([own], earlierWindow))).toEqual({
            from: at('2026-03-02T22:00Z'),
            cause: latestCause,
        });
        const laterWindow = entryWith({
            endLatest: at('2026-03-03T02:00Z'),
            latestCause,
        });
        expect(lateOf(state, withOwnLatest([own], laterWindow))).toEqual({
            from: own,
            cause: { instant: own, limit: own },
        });
    });

    test('is null for an entry not placed', () => {
        expect(
            lateOf(state, {
                planned: [],
                scheduled: [],
                window: windowWith(at('2026-03-03T01:00Z')),
            }),
        ).toBe(null);
    });
});

const days = (d) => Temporal.Duration.from({ hours: 24 * d });
const startOfM = {
    ref: 'M',
    edge: 'start',
    side: 'after',
    gap: new Temporal.Duration(),
    gapIn: null,
};

describe('late limit label', () => {
    test('names an own limit by entry name', () => {
        const limit = {
            ...startOfM,
            side: 'before',
            gap: Temporal.Duration.from('P1D'),
        };
        expect(lateLimitLabel({ limit }, 'UTC', nameOf)).toBe(
            'by 1d before start of Delivery',
        );
    });
});

describe('labels', () => {
    test('slackLabel shows positive slack only', () => {
        expect(slackLabel(days(2))).toBe('+2d slack');
        expect(slackLabel(days(0))).toBe(null);
        expect(slackLabel(days(-1))).toBe(null);
        expect(slackLabel(null)).toBe(null);
    });

    test('lateLabel shows the lateness', () => {
        const late = entryWith({ endLatest: at('2026-03-02T04:00Z') });
        expect(lateLabel(state, late)).toBe('1d late');
        expect(lateLabel(state, entryWith())).toBe(null);
    });

    test('late text derives from the drawn end', () => {
        const entry = {
            ...entryWith({ endLatest: at('2026-03-02T04:00Z') }),
            id: 'P',
        };
        expect(lateLabel(state, entry)).toBe('1d late');
        expect(lateHint(state, entry, 'UTC', nameOf)).toContain(
            'P ends 1d after',
        );
    });

    test('lateLimitLabel names an own limit or another entry by name', () => {
        const labelFor = (cause) => lateLimitLabel(cause, 'UTC', nameOf);
        expect(labelFor({ limit: startOfM })).toBe('by start of Delivery');
        expect(labelFor({ id: 'C', edge: 'start' })).toBe('for Cover');
        expect(labelFor(null)).toBe(null);
    });
});

describe('lateLimitEdge', () => {
    test('is the anchored edge, the edge of another entry, or null', () => {
        const causeFor = lateLimitEdge;
        expect(causeFor({ limit: startOfM })).toEqual({
            id: 'M',
            edge: 'start',
        });
        expect(causeFor({ id: 'C', edge: 'end' })).toEqual({
            id: 'C',
            edge: 'end',
        });
        expect(causeFor({ limit: at('2026-03-02T00:00Z') })).toBeNull();
        expect(causeFor(null)).toBeNull();
    });
});

describe('hints', () => {
    test('slackHint says how much later the entry can start', () => {
        expect(slackHint({ id: 'R', name: 'Review' }, days(2))).toBe(
            'Review can start up to 2d later without missing a latest end.',
        );
        expect(slackHint({ id: 'R' }, days(2))).toMatch(/^R can start/);
    });

    test('lateHint names the cause of the latest end', () => {
        const endLatest = at('2026-03-02T04:00Z');
        const entry = {
            ...entryWith({ endLatest, latestCause: { limit: startOfM } }),
            id: 'P',
            name: 'Polish',
        };
        expect(lateHint(state, entry, 'UTC', nameOf)).toBe(
            'Polish ends 1d after its latest end (by start of Delivery): shorten it or move it earlier.',
        );
        expect(
            lateHint(
                state,
                {
                    ...entry,
                    window: windowWith(endLatest, { id: 'C', edge: 'start' }),
                },
                'UTC',
                nameOf,
            ),
        ).toContain('(for Cover)');
    });
});

describe('overdue effort', () => {
    const twoDays = Temporal.Duration.from({ days: 2 });

    test('the label names the overdue effort', () => {
        expect(overdueEffortLabel(twoDays)).toBe('2d overdue');
    });

    test('the hint names the entry and what to do', () => {
        expect(overdueEffortHint({ id: 'D', name: 'Draft' }, twoDays)).toBe(
            'Draft has 2d of remaining effort before now: record progress or move it later.',
        );
    });
});
