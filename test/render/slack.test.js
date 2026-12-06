import { describe, expect, test } from 'vitest';
import {
    isCritical,
    latestEndLabel,
    overdueHint,
    overdueLabel,
    slackHint,
    slackLabel,
    overdueFrom,
    slackLine,
} from '../../src/render/slack.js';
import { Temporal } from '../../src/time/temporal_utils.js';
import { describeBound } from '../../src/core/index.js';

const at = (iso) => Temporal.Instant.from(iso);
const names = { M: 'Delivery', C: 'Cover' };
const nameOf = (id) => names[id] ?? id;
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

const days = (d) => Temporal.Duration.from({ hours: 24 * d });
const untilBound = { ref: 'M', at: 'start', offset: null };

describe('labels', () => {
    test('slackLabel shows positive slack only', () => {
        expect(slackLabel({ slack: days(2) })).toBe('+2d slack');
        expect(slackLabel({ slack: days(0) })).toBe(null);
        expect(slackLabel({ slack: days(-1) })).toBe(null);
        expect(slackLabel({ slack: null })).toBe(null);
    });

    test('overdueLabel shows the lateness', () => {
        const late = {
            ...entryWith({ slack: days(-1) }),
            latestEnd: at('2026-03-02T04:00Z'),
        };
        expect(overdueLabel(late)).toBe('1d late');
        expect(overdueLabel(entryWith({ slack: days(1) }))).toBe(null);
    });

    test('overdue text derives from the drawn end, not from slack', () => {
        const latestEnd = at('2026-03-02T04:00Z');
        for (const slack of [null, days(0), days(2)]) {
            const entry = { ...entryWith({ slack, latestEnd }), id: 'P' };
            expect(overdueLabel(entry)).toBe('1d late');
            expect(overdueHint(entry, 'UTC', nameOf)).toContain(
                'P ends 1d after',
            );
        }
    });

    test('latestEndLabel names an until bound or a dependent by name', () => {
        expect(
            latestEndLabel(
                { latestEndSetBy: { until: untilBound } },
                'UTC',
                nameOf,
            ),
        ).toBe('until start of Delivery');
        expect(
            latestEndLabel(
                { latestEndSetBy: { dependent: 'C' } },
                'UTC',
                nameOf,
            ),
        ).toBe('for Cover');
        expect(latestEndLabel({ latestEndSetBy: null }, 'UTC', nameOf)).toBe(
            null,
        );
    });

    test('describeBound with names names the referenced entry, keeping the offset', () => {
        const bound = {
            ref: 'M',
            at: 'end',
            offset: Temporal.Duration.from({ days: -2 }),
        };
        expect(describeBound(bound, 'UTC', nameOf)).toBe(
            'end of Delivery - 2d',
        );
        expect(describeBound(bound, 'UTC')).toBe('M.end - 2d');
    });
});

describe('hints', () => {
    test('slackHint says how much later the entry can start', () => {
        expect(slackHint({ id: 'R', name: 'Review', slack: days(2) })).toBe(
            'Review can start up to 2d later without missing an until.',
        );
        expect(slackHint({ id: 'R', slack: days(2) })).toMatch(/^R can start/);
    });

    test('overdueHint names the cause of the latest end', () => {
        const entry = {
            ...entryWith({
                slack: days(-1),
                latestEnd: at('2026-03-02T04:00Z'),
            }),
            id: 'P',
            name: 'Polish',
            latestEndSetBy: { until: untilBound },
        };
        expect(overdueHint(entry, 'UTC', nameOf)).toBe(
            'Polish ends 1d after its latest end (until start of Delivery): shorten it or move it earlier.',
        );
        expect(
            overdueHint(
                { ...entry, latestEndSetBy: { dependent: 'C' } },
                'UTC',
                nameOf,
            ),
        ).toContain('(for Cover)');
    });
});
