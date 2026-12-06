import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import {
    State,
    plannedSpan,
    referencesOf,
    scheduledEnd,
    scheduledStart,
} from '../../src/core/state.js';

const at = (iso) => Temporal.Instant.from(iso);

function entry(id, from = [], scheduled = []) {
    return {
        id,
        name: id,
        kind: 'task',
        planned: [
            {
                id: `${id}#0`,
                effort: Temporal.Duration.from('P1D'),
                from,
                until: [],
            },
        ],
        scheduled,
        progress: 0,
        display: {},
    };
}

const endOf = (ref) => [{ ref, at: 'end' }];
const ids = (entries) => entries.map((e) => e.id);

function stateOf(...entries) {
    const state = new State();
    state.replaceAll(entries);
    return state;
}

describe('State.order', () => {
    test('puts a referencing entry after its reference', () => {
        const { order, cyclic } = stateOf(
            entry('B', endOf('A')),
            entry('A'),
        ).order();
        expect(ids(order)).toEqual(['A', 'B']);
        expect(cyclic).toEqual([]);
    });

    test('collects cycles and entries behind them', () => {
        const { order, cyclic } = stateOf(
            entry('A', endOf('B')),
            entry('B', endOf('A')),
            entry('C', endOf('B')),
            entry('D'),
        ).order();
        expect(ids(order)).toEqual(['D']);
        expect(ids(cyclic)).toEqual(['A', 'B', 'C']);
    });

    test('splits cyclic entries into members and blocked', () => {
        const { members, blocked } = stateOf(
            entry('A', endOf('B')),
            entry('B', endOf('A')),
            entry('C', endOf('B')),
        ).order();
        expect(ids(members)).toEqual(['A', 'B']);
        expect(ids(blocked)).toEqual(['C']);
    });

    test('ignores unknown references', () => {
        const state = stateOf(entry('A', endOf('X')));
        expect(ids(state.order().order)).toEqual(['A']);
        expect(state.referencePairs()).toEqual([]);
    });
});

describe('State.referencePairs', () => {
    test('lists each pair once', () => {
        const b = entry('B', endOf('A'));
        b.planned[0].until = [{ ref: 'A', at: 'start' }];
        expect(stateOf(entry('A'), b).referencePairs()).toEqual([
            { from: 'A', to: 'B' },
        ]);
    });

    test('a self-reference draws no arrow but is a cycle', () => {
        const state = stateOf(entry('A', endOf('A')), entry('B', endOf('A')));
        expect(state.referencePairs()).toEqual([{ from: 'A', to: 'B' }]);
        expect(ids(state.order().members)).toEqual(['A']);
    });
});

describe('State mutation', () => {
    test('dependents follow remove', () => {
        const state = stateOf(entry('A'), entry('B', endOf('A')));
        expect(ids(state.dependents('A'))).toEqual(['B']);
        state.remove('B');
        expect(state.dependents('A')).toEqual([]);
    });

    test('add, replace and entry', () => {
        const state = stateOf(entry('A'), entry('B'));
        state.add(entry('C', endOf('A')));
        const replacement = entry('B', endOf('C'));
        state.replace(replacement);
        expect(ids(state.entries)).toEqual(['A', 'B', 'C']);
        expect(state.entry('B')).toBe(replacement);
        expect(ids(state.dependents('C'))).toEqual(['B']);
        expect(state.entry('Z')).toBeUndefined();
    });

    test('timeZone defaults to UTC', () => {
        expect(new State().timeZone).toBe('UTC');
        expect(new State({ timeZone: 'Europe/Berlin' }).timeZone).toBe(
            'Europe/Berlin',
        );
    });
});

describe('State.extent', () => {
    const scheduledSlot = (start, end) => ({
        planned: 'x#0',
        start: at(start),
        end: at(end),
    });

    test('is null when empty', () => {
        expect(new State().extent()).toBeNull();
        expect(stateOf(entry('A')).extent()).toBeNull();
    });

    test('spans all ScheduledSlots', () => {
        const state = stateOf(
            entry(
                'A',
                [],
                [scheduledSlot('2026-03-02T00:00:00Z', '2026-03-03T00:00:00Z')],
            ),
            entry(
                'B',
                [],
                [scheduledSlot('2026-03-01T00:00:00Z', '2026-03-02T00:00:00Z')],
            ),
        );
        const { start, end } = state.extent();
        expect(start.toString()).toBe('2026-03-01T00:00:00Z');
        expect(end.toString()).toBe('2026-03-03T00:00:00Z');
    });
});

describe('entry helpers', () => {
    test('scheduledStart and scheduledEnd', () => {
        const e = entry(
            'A',
            [],
            [
                {
                    planned: 'A#0',
                    start: at('2026-03-01T00:00:00Z'),
                    end: at('2026-03-02T00:00:00Z'),
                },
                {
                    planned: 'A#0',
                    start: at('2026-03-03T00:00:00Z'),
                    end: at('2026-03-04T00:00:00Z'),
                },
            ],
        );
        expect(scheduledStart(e).toString()).toBe('2026-03-01T00:00:00Z');
        expect(scheduledEnd(e).toString()).toBe('2026-03-04T00:00:00Z');
        expect(scheduledStart(entry('B'))).toBeUndefined();
        expect(scheduledEnd(entry('B'))).toBeUndefined();
    });

    test('referencesOf skips instants', () => {
        const e = entry('A', [at('2026-03-01T00:00:00Z'), ...endOf('X')]);
        e.planned[0].until = [{ ref: 'Y', at: 'start' }];
        expect(referencesOf(e)).toEqual([
            { ref: 'X', at: 'end' },
            { ref: 'Y', at: 'start' },
        ]);
    });
});

describe('plannedSpan', () => {
    const scheduledSlot = (planned, start, end) => ({
        planned,
        start: at(start),
        end: at(end),
    });
    const scheduledSlots = [
        scheduledSlot('A#0', '2026-12-04T09:00Z', '2026-12-04T17:00Z'),
        scheduledSlot('A#0', '2026-12-07T09:00Z', '2026-12-07T13:00Z'),
        scheduledSlot('A#1', '2026-12-08T09:00Z', '2026-12-08T17:00Z'),
    ];
    test('spans the first start to the last end of one PlannedSlot', () => {
        expect(plannedSpan(entry('A', [], scheduledSlots), 'A#0')).toEqual({
            start: at('2026-12-04T09:00Z'),
            end: at('2026-12-07T13:00Z'),
        });
    });
    test('is undefined without ScheduledSlots', () => {
        expect(
            plannedSpan(entry('A', [], scheduledSlots), 'A#2'),
        ).toBeUndefined();
    });
});

describe('State copy', () => {
    test('keeps the settings and copies the entries shallowly', () => {
        const state = new State({
            timeZone: 'Europe/Berlin',
            now: at('2026-03-01T00:00Z'),
        });
        state.replaceAll([entry('A'), entry('B', [{ ref: 'A', at: 'end' }])]);
        state.scheduledAt = at('2026-03-02T00:00Z');
        const copy = state.copy();
        expect(copy.timeZone).toBe('Europe/Berlin');
        expect(copy.now).toBe(state.now);
        expect(copy.scheduledAt).toBe(state.scheduledAt);
        expect(copy.availability).toBe(state.availability);
        expect(copy.timeSets).toBe(state.timeSets);
        expect(copy.entry('A')).not.toBe(state.entry('A'));
        expect(copy.entry('A')).toEqual(state.entry('A'));
        expect(copy.dependents('A').map((e) => e.id)).toEqual(['B']);
        copy.entry('A').scheduled = [{}];
        expect(state.entry('A').scheduled).toEqual([]);
    });
});
