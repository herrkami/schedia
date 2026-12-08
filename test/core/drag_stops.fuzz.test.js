import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { Core } from '../../src/core/core.js';
import { scheduledEnd, scheduledStart } from '../../src/core/scheduled.js';
import { aim, dragSteps, stepToward } from '../../src/input/drag.js';

// Random charts of 3 to 6 entries, each task and milestone dragged by every
// kind of drag; a stopped drag must make nothing late or conflicting.
const NOW = Temporal.Instant.from('2026-01-01T00:00:00Z');
const DAY0 = Temporal.Instant.from('2026-12-01T00:00:00Z');
const days = (instant, n) => instant.add({ hours: 24 * n });
const duration = (days) => Temporal.Duration.from(`P${days}D`);
const dependency = (ref, edge, offsetDays, side = 'after') => ({
    ref,
    edge,
    side,
    offset: duration(offsetDays),
    offsetIn: null,
});

/** Mulberry32: a small seeded generator in [0, 1). */
function randomOf(seed) {
    let a = seed;
    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function chartOf(seed, withGroup) {
    const random = randomOf(seed);
    const below = (n) => Math.floor(random() * n);
    const count = 3 + below(4);
    const entryOf = (id, kind, effort, start, end) => ({
        id,
        name: id,
        kind,
        placement: null,
        planned: [{ id: `${id}#0`, effort, start, end }],
        scheduled: [],
        progress: 0,
        display: {},
    });
    const entries = [];
    for (let i = 0; i < count; i++) {
        const kind = random() < 0.15 ? 'milestone' : 'task';
        const start = { earliest: [], latest: [] };
        const end = { earliest: [], latest: [] };
        if (i === 0 || random() < 0.4)
            start.earliest.push(days(DAY0, below(12)));
        const dependencies = i === 0 ? 0 : 1 + below(2);
        for (let j = 0; j < dependencies; j++) {
            const ref = `E${below(i)}`;
            const list = random() < 0.8 ? start.earliest : end.earliest;
            const edge = random() < 0.7 ? 'end' : 'start';
            list.push(dependency(ref, edge, below(3)));
        }
        if (start.earliest.length + end.earliest.length === 0)
            start.earliest.push(DAY0);
        if (random() < 0.6) {
            const ref = below(count);
            if (ref !== i) {
                const list = random() < 0.7 ? end.latest : start.latest;
                const edge = random() < 0.5 ? 'end' : 'start';
                const offset = below(4);
                const side = random() < 0.5 ? 'after' : 'before';
                list.push(dependency(`E${ref}`, edge, offset, side));
            }
        }
        if (random() < 0.3) end.latest.push(days(DAY0, 10 + below(25)));
        const effort =
            kind === 'task'
                ? duration(1 + below(3))
                : Temporal.Duration.from('PT0S');
        entries.push(entryOf(`E${i}`, kind, effort, start, end));
    }
    if (withGroup && random() < 0.7) {
        const first = `E${below(count)}`;
        const last = `E${below(count)}`;
        const start = {
            earliest: [dependency(first, 'start', 0)],
            latest: [dependency(first, 'start', 0)],
        };
        if (random() < 0.5) start.earliest.push(days(DAY0, below(6) - 3));
        const end = {
            earliest: [dependency(last, 'end', 0)],
            latest: [dependency(last, 'end', 0)],
        };
        entries.push(
            entryOf('G', 'group', Temporal.Duration.from('PT0S'), start, end),
        );
    }
    return entries;
}

const lateOrConflict = (problems) =>
    problems
        .filter(({ code }) => code === 'late' || code === 'conflict')
        .map(({ code, message }) => `${code}: ${message}`);

const OFFSETS = [-8, -3, -1, 1, 3, 8];

/** The drags of each task and milestone that make an edge late or conflict. */
function failedDrags(seed, withGroup) {
    const failed = [];
    const entries = chartOf(seed, withGroup);
    const coreOf = () => {
        const core = new Core({ now: NOW, timeZone: 'UTC' });
        core.load({ timeZone: 'UTC', entries });
        return core;
    };
    if (lateOrConflict(coreOf().problems).length > 0) return failed;
    for (const { id, kind } of entries) {
        if (kind === 'group') continue;
        const types =
            kind === 'task'
                ? ['move', 'resize-left', 'resize-right']
                : ['move'];
        for (const type of types)
            for (const offset of OFFSETS) {
                const core = coreOf();
                const entry = core.state.entry(id);
                const start =
                    type === 'resize-right'
                        ? scheduledEnd(entry)
                        : scheduledStart(entry);
                const steps = dragSteps(type, entry, start);
                aim(steps, days(start, offset));
                stepToward(steps, core);
                const { edit } = steps.accepted;
                if (edit) core.request(edit);
                const problems = lateOrConflict(core.problems);
                if (problems.length > 0)
                    failed.push({ seed, edit: JSON.stringify(edit), problems });
            }
    }
    return failed;
}

describe('stopped drags make nothing late', () => {
    // Seeds of the fuzz runs that found the stops' offsets, then a range.
    const seeds = [100278, 100015, 100016, 200079, 100173];
    for (let seed = 300000; seed < 300040; seed++) seeds.push(seed);

    test('without groups', { timeout: 20_000 }, () => {
        const failed = seeds.flatMap((seed) => failedDrags(seed, false));
        expect(failed).toEqual([]);
    });

    test('with a group', { timeout: 20_000 }, () => {
        const failed = seeds.flatMap((seed) => failedDrags(seed, true));
        expect(failed).toEqual([]);
    });
});
