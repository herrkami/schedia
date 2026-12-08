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
    slackLines,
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

describe('slackLines', () => {
    const entry = entryWith();
    const noOffsets = { start: null, end: null };
    const startX = toX(at('2026-03-02T00:00Z'));
    const endX = toX(at('2026-03-03T04:00Z'));

    test('runs from each bar edge outwards by the slack', () => {
        expect(
            slackLines(
                entry,
                { before: hours(2), after: hours(6) },
                noOffsets,
                toX,
            ),
        ).toEqual({
            before: { x1: startX - 2, x2: startX },
            after: { x1: endX, x2: endX + 6 },
        });
    });

    test('starts beyond the outer offset end on each side', () => {
        const offsetEnds = { start: startX - 5, end: endX + 3 };
        expect(
            slackLines(
                entry,
                { before: hours(2), after: hours(6) },
                offsetEnds,
                toX,
            ),
        ).toEqual({
            before: { x1: startX - 7, x2: startX - 5 },
            after: { x1: endX + 3, x2: endX + 9 },
        });
    });

    test('measures the slack with the given shift', () => {
        const shift = (instant, duration, direction) =>
            instant.add({ hours: 2 * direction * duration.hours });
        expect(
            slackLines(
                entry,
                { before: hours(1), after: hours(3) },
                noOffsets,
                toX,
                shift,
            ),
        ).toEqual({
            before: { x1: startX - 2, x2: startX },
            after: { x1: endX, x2: endX + 6 },
        });
    });

    test('draws nothing for a side with zero, negative or no slack', () => {
        expect(
            slackLines(
                entry,
                { before: hours(0), after: hours(-2) },
                noOffsets,
                toX,
            ),
        ).toEqual({});
        expect(
            slackLines(
                entry,
                { before: null, after: hours(1) },
                noOffsets,
                toX,
            ),
        ).toEqual({ after: { x1: endX, x2: endX + 1 } });
        expect(slackLines(entry, null, noOffsets, toX)).toEqual({});
        expect(
            slackLines(
                { ...entry, scheduled: [] },
                { before: hours(1), after: hours(1) },
                noOffsets,
                toX,
            ),
        ).toEqual({});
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
        expect(lateOf(entryWith({ endLatest, latestCause }), null)).toEqual({
            from: endLatest,
            cause: latestCause,
        });
    });

    test('is null when the entry ends by the latest end or has none', () => {
        for (const endLatest of [at('2026-03-03T04:00Z'), null])
            expect(lateOf(entryWith({ endLatest }), null)).toBe(null);
        expect(lateOf({ ...entryWith(), window: null }, null)).toBe(null);
    });

    const missedAt = (limit) => ({ instant: limit, limit });

    test('is the missed own limit when the window has no latest end', () => {
        const limit = at('2026-03-03T01:00Z');
        expect(lateOf(entryWith(), missedAt(limit))).toEqual({
            from: limit,
            cause: missedAt(limit),
        });
    });

    test('is the earlier of the window latest end and a missed own limit', () => {
        const latestCause = { id: 'C', edge: 'start' };
        const own = at('2026-03-03T01:00Z');
        const earlierWindow = entryWith({
            endLatest: at('2026-03-02T22:00Z'),
            latestCause,
        });
        expect(lateOf(earlierWindow, missedAt(own))).toEqual({
            from: at('2026-03-02T22:00Z'),
            cause: latestCause,
        });
        const laterWindow = entryWith({
            endLatest: at('2026-03-03T02:00Z'),
            latestCause,
        });
        expect(lateOf(laterWindow, missedAt(own))).toEqual({
            from: own,
            cause: missedAt(own),
        });
    });

    test('is null for an entry not scheduled', () => {
        expect(
            lateOf(
                {
                    planned: [],
                    scheduled: [],
                    window: windowWith(at('2026-03-03T01:00Z')),
                },
                null,
            ),
        ).toBe(null);
    });
});

const days = (d) => Temporal.Duration.from({ hours: 24 * d });
const startOfM = {
    ref: 'M',
    edge: 'start',
    side: 'after',
    offset: new Temporal.Duration(),
    offsetIn: null,
};

describe('late limit label', () => {
    test('names an own limit by entry name', () => {
        const limit = {
            ...startOfM,
            side: 'before',
            offset: Temporal.Duration.from('P1D'),
        };
        expect(lateLimitLabel({ limit }, 'UTC', nameOf)).toBe(
            'by 1d before start of Delivery',
        );
    });
});

describe('labels', () => {
    test('slackLabel is the short duration', () => {
        expect(slackLabel(days(2))).toBe('2d');
    });

    test('lateLabel shows the lateness', () => {
        const entry = entryWith({ endLatest: at('2026-03-02T04:00Z') });
        expect(lateLabel(entry, lateOf(entry, null))).toBe('1d late');
        expect(lateLabel(entryWith(), null)).toBe(null);
    });

    test('late text derives from the drawn end', () => {
        const entry = {
            ...entryWith({ endLatest: at('2026-03-02T04:00Z') }),
            id: 'P',
        };
        const late = lateOf(entry, null);
        expect(lateLabel(entry, late)).toBe('1d late');
        expect(lateHint(entry, late, 'UTC', nameOf)).toContain(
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
    test('slackHint names the slack on both sides', () => {
        const entry = { id: 'R', name: 'Content' };
        expect(slackHint(entry, { before: days(1), after: days(2) })).toBe(
            'Content has 1d slack before and 2d slack after.',
        );
        expect(slackHint({ id: 'R' }, { before: days(0), after: null })).toBe(
            'R has 0d slack before and 0d slack after.',
        );
    });

    test('lateHint names the cause of the latest end', () => {
        const endLatest = at('2026-03-02T04:00Z');
        const entry = {
            ...entryWith({ endLatest, latestCause: { limit: startOfM } }),
            id: 'P',
            name: 'Polish',
        };
        expect(lateHint(entry, lateOf(entry, null), 'UTC', nameOf)).toBe(
            'Polish ends 1d after its latest end (by start of Delivery): shorten it or move it earlier.',
        );
        const forCover = {
            ...entry,
            window: windowWith(endLatest, { id: 'C', edge: 'start' }),
        };
        expect(
            lateHint(forCover, lateOf(forCover, null), 'UTC', nameOf),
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
