import { describe, expect, test } from 'vitest';
import {
    isCritical,
    lateness,
    overdueFrom,
    slackLine,
} from '../../src/render/slack.js';
import { Temporal } from '../../src/time/temporal_utils.js';

const at = (iso) => Temporal.Instant.from(iso);
const hours = (h) => Temporal.Duration.from({ hours: h });
const toX = (instant) => instant.epochMilliseconds / 3_600_000;

const entryWith = ({ slack, latestEnd = null }) => ({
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
    latestEnd,
    slack,
});

describe('slackLine', () => {
    test('runs from the last ScheduledSlot end to latestEnd for positive slack', () => {
        const entry = entryWith({
            slack: hours(6),
            latestEnd: at('2026-03-03T10:00Z'),
        });
        expect(slackLine(entry, toX)).toEqual({
            x1: toX(at('2026-03-03T04:00Z')),
            x2: toX(at('2026-03-03T10:00Z')),
        });
    });

    test('is null for zero, negative or null slack', () => {
        const latestEnd = at('2026-03-03T04:00Z');
        expect(slackLine(entryWith({ slack: hours(0), latestEnd }), toX)).toBe(
            null,
        );
        expect(slackLine(entryWith({ slack: hours(-2), latestEnd }), toX)).toBe(
            null,
        );
        expect(slackLine(entryWith({ slack: null, latestEnd }), toX)).toBe(
            null,
        );
    });

    test('is null without a latestEnd after the end', () => {
        expect(slackLine(entryWith({ slack: hours(6) }), toX)).toBe(null);
        expect(
            slackLine(
                entryWith({
                    slack: hours(6),
                    latestEnd: at('2026-03-03T04:00Z'),
                }),
                toX,
            ),
        ).toBe(null);
    });
});

describe('isCritical', () => {
    test('holds for zero and negative slack only', () => {
        expect(isCritical({ slack: hours(0) })).toBe(true);
        expect(isCritical({ slack: hours(-1) })).toBe(true);
        expect(isCritical({ slack: hours(1) })).toBe(false);
        expect(isCritical({ slack: null })).toBe(false);
    });
});

describe('lateness', () => {
    test('is the negated slack when negative', () => {
        expect(lateness({ slack: hours(-3) })).toEqual(hours(3));
        expect(lateness({ slack: hours(0) })).toBe(null);
        expect(lateness({ slack: hours(3) })).toBe(null);
        expect(lateness({ slack: null })).toBe(null);
    });
});

describe('overdueFrom', () => {
    test('is latestEnd when the last ScheduledSlot ends after it', () => {
        const latestEnd = at('2026-03-03T01:00Z');
        expect(overdueFrom(entryWith({ slack: hours(-3), latestEnd }))).toBe(
            latestEnd,
        );
    });

    test('is null when the entry ends by latestEnd or has none', () => {
        for (const latestEnd of [at('2026-03-03T04:00Z'), null])
            expect(overdueFrom(entryWith({ slack: null, latestEnd }))).toBe(
                null,
            );
    });

    test('is null for an entry not placed', () => {
        expect(
            overdueFrom({ scheduled: [], latestEnd: at('2026-03-03T01:00Z') }),
        ).toBe(null);
    });
});
