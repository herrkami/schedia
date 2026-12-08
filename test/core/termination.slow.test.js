import { expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { State } from '../../src/core/state.js';
import { schedule } from '../../src/core/scheduler.js';
import {
    allowedEdgesOf,
    overdueEffortOf,
    slackOf,
} from '../../src/core/index.js';
import { TimeSet } from '../../src/time/time_set.js';

// Before every test date.
const NOW = Temporal.Instant.from('2026-01-01T00:00:00Z');

function mulberry32(seed) {
    let a = seed;
    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const BASE = Temporal.Instant.from('2026-12-01T00:00:00Z');
const AVAILABILITIES = [
    TimeSet.always,
    TimeSet.never,
    TimeSet.weekly({ sat: [['12:00', '12:01']] }, 'UTC'),
    TimeSet.of([
        {
            start: Temporal.Instant.from('2026-12-03T10:00:00Z'),
            end: Temporal.Instant.from('2026-12-03T12:00:00Z'),
        },
    ]),
];

function randomState(random) {
    const pick = (list) => list[Math.floor(random() * list.length)];
    const count = 1 + Math.floor(random() * 8);
    const ids = Array.from({ length: count }, (_, i) => `E${i}`);
    const minutes = (range) => Math.round((random() * 2 - 1) * range);
    const randomLimit = () => {
        if (random() < 0.3) return BASE.add({ minutes: minutes(10 * 24 * 60) });
        const ref = random() < 0.1 ? 'missing' : pick(ids);
        const offset = random() < 0.6 ? minutes(3 * 24 * 60) : 0;
        return {
            ref,
            edge: pick(['start', 'end']),
            side: offset < 0 ? 'before' : 'after',
            offset: Temporal.Duration.from({ minutes: Math.abs(offset) }),
            offsetIn: null,
        };
    };
    const limits = () =>
        Array.from({ length: Math.floor(random() * 3) }, randomLimit);
    const entries = ids.map((id) => {
        const kind = pick(['task', 'task', 'group', 'milestone']);
        const plannedCount = kind === 'task' && random() < 0.3 ? 2 : 1;
        const planned = Array.from({ length: plannedCount }, (_, index) => ({
            id: `${id}#${index}`,
            effort:
                kind === 'task'
                    ? Temporal.Duration.from({
                          minutes: 1 + Math.floor(random() * 3 * 24 * 60),
                      })
                    : new Temporal.Duration(),
            start: { earliest: limits(), latest: limits() },
            end: { earliest: limits(), latest: limits() },
        }));
        return {
            id,
            name: id,
            kind,
            planned,
            scheduled: [],
            window: null,
            resolvedLimits: null,
            progress: 0,
            display: {},
        };
    });
    const state = new State({
        now: NOW,
        timeZone: 'UTC',
        availability: pick(AVAILABILITIES),
    });
    state.replaceAll(entries);
    return state;
}

test(
    'schedule and its derived values return for random states',
    { timeout: 120_000 },
    () => {
        const random = mulberry32(20261205);
        for (let i = 0; i < 300; i++) {
            const state = randomState(random);
            const result = schedule(state);
            expect(result.changed).toBeInstanceOf(Set);
            expect(Array.isArray(result.problems)).toBe(true);
            for (const entry of state.entries) {
                allowedEdgesOf(state, entry);
                slackOf(state, entry);
                overdueEffortOf(state, entry);
            }
        }
    },
);
