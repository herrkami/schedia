import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { TimeSet } from '../../src/time/time_set.js';
import { State } from '../../src/core/state.js';
import {
    dependenciesOf,
    dependencyTypeFor,
    describeLimit,
    hasOwnTime,
    ownTimeOf,
    isFixed,
    outerDependencies,
    resolveDependency,
    resolvedDependencies,
    shiftByOffset,
} from '../../src/core/limits.js';

const at = (iso) => Temporal.Instant.from(iso);
const duration = (iso) => Temporal.Duration.from(iso);
const dependency = (overrides = {}) => ({
    ref: 'design',
    edge: 'end',
    side: 'after',
    offset: duration('P1D'),
    offsetIn: null,
    ...overrides,
});
const entryScheduledAt = (id, start, end) => ({
    id,
    planned: [],
    scheduled: [{ start, end }],
});

describe('describeLimit', () => {
    test('writes a dependency as a spec does, or as a label given names', () => {
        const nameOf = () => 'Design';
        expect(describeLimit(dependency(), 'UTC')).toBe('1d after design.end');
        expect(describeLimit(dependency(), 'UTC', nameOf)).toBe(
            '1d after end of Design',
        );
        expect(describeLimit(dependency({ side: 'before' }), 'UTC')).toBe(
            '1d before design.end',
        );
    });

    test('omits a zero offset', () => {
        const limit = dependency({ offset: new Temporal.Duration() });
        expect(describeLimit(limit, 'UTC')).toBe('design.end');
        expect(describeLimit(limit, 'UTC', () => 'Design')).toBe(
            'end of Design',
        );
    });

    test('names the TimeSet of an offset', () => {
        const limit = dependency({
            offset: duration('PT8H'),
            offsetIn: 'office',
        });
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
        expect(isFixed(dependency())).toBe(false);
    });
});

describe('hasOwnTime', () => {
    const fixed = at('2026-03-02T00:00:00Z');
    const edge = (earliest, latest) => ({ earliest, latest });
    const task = (start, end) => ({
        kind: 'task',
        planned: [{ start, end }],
    });

    test('a start has one in its earliest list, an end in its latest list', () => {
        const entry = task(edge([fixed], []), edge([], []));
        expect(hasOwnTime(entry, 'start')).toBe(true);
        expect(hasOwnTime(entry, 'end')).toBe(false);
        const late = task(edge([dependency()], [fixed]), edge([fixed], []));
        expect(hasOwnTime(late, 'start')).toBe(false);
        expect(hasOwnTime(late, 'end')).toBe(false);
        expect(hasOwnTime(task(edge([], []), edge([], [fixed])), 'end')).toBe(
            true,
        );
    });

    test('a milestone has its earliest on its start and its latest on its end, like a task', () => {
        const forward = {
            kind: 'milestone',
            planned: [{ start: edge([fixed], []), end: edge([], []) }],
        };
        expect(hasOwnTime(forward, 'start')).toBe(true);
        expect(hasOwnTime(forward, 'end')).toBe(false);
        const backward = {
            kind: 'milestone',
            planned: [{ start: edge([], []), end: edge([], [fixed]) }],
        };
        expect(hasOwnTime(backward, 'start')).toBe(false);
        expect(hasOwnTime(backward, 'end')).toBe(true);
    });
});

describe('ownTimeOf', () => {
    const early = at('2026-03-02T00:00:00Z');
    const late = at('2026-03-05T00:00:00Z');
    const edge = (earliest, latest) => ({ earliest, latest });

    test('is the own time that counts: the latest earliest, the earliest latest', () => {
        const entry = {
            kind: 'task',
            planned: [
                {
                    start: edge([early, dependency(), late], [early]),
                    end: edge([early], [late, dependency(), early]),
                },
            ],
        };
        expect(ownTimeOf(entry, 'start')).toEqual(late);
        expect(ownTimeOf(entry, 'end')).toEqual(early);
    });

    test('is null without an own time', () => {
        const entry = {
            kind: 'task',
            planned: [{ start: edge([dependency()], []), end: edge([], []) }],
        };
        expect(ownTimeOf(entry, 'start')).toBe(null);
        expect(ownTimeOf(entry, 'end')).toBe(null);
    });

    test('a milestone has its latest only on its end', () => {
        const backward = {
            kind: 'milestone',
            planned: [{ start: edge([], []), end: edge([], [late]) }],
        };
        expect(ownTimeOf(backward, 'start')).toBe(null);
        expect(ownTimeOf(backward, 'end')).toEqual(late);
    });
});

describe('dependenciesOf', () => {
    test('collects the dependencies of both edges and sides of all PlannedSlots', () => {
        const fixed = at('2026-03-02T00:00:00Z');
        const edge = (earliest, latest) => ({ earliest, latest });
        const entry = {
            planned: [
                {
                    start: edge(
                        [dependency({ ref: 'a', edge: 'end' }), fixed],
                        [],
                    ),
                    end: edge([], [dependency({ ref: 'b', edge: 'start' })]),
                },
                {
                    start: edge([], []),
                    end: edge([dependency({ ref: 'c', edge: 'end' })], []),
                },
            ],
        };
        expect(dependenciesOf(entry)).toEqual([
            { ref: 'a', edge: 'end' },
            { ref: 'b', edge: 'start' },
            { ref: 'c', edge: 'end' },
        ]);
    });
});

describe('outerDependencies', () => {
    test('lists the dependencies of the first start and the last end with their edge and list', () => {
        const fixed = at('2026-03-02T00:00:00Z');
        const edge = (earliest, latest) => ({ earliest, latest });
        const a = dependency({ ref: 'a' });
        const b = dependency({ ref: 'b', side: 'before' });
        const c = dependency({ ref: 'c' });
        const inner = dependency({ ref: 'inner' });
        const entry = {
            planned: [
                { start: edge([fixed, a], []), end: edge([inner], []) },
                { start: edge([inner], []), end: edge([], [b, c]) },
            ],
        };
        expect(outerDependencies(entry)).toEqual([
            { edge: 'start', list: 'earliest', limit: a },
            { edge: 'end', list: 'latest', limit: b },
            { edge: 'end', list: 'latest', limit: c },
        ]);
    });
});

describe('resolveDependency', () => {
    const state = new State({ timeZone: 'UTC' });
    const resolveIn = (target, limit, targetState) => {
        targetState.replaceAll([target]);
        return resolveDependency(limit, targetState);
    };

    test('adds a calendar offset to the scheduled edge', () => {
        const target = entryScheduledAt(
            'design',
            at('2026-03-01T00:00:00Z'),
            at('2026-03-02T00:00:00Z'),
        );
        expect(resolveIn(target, dependency(), state)).toEqual(
            at('2026-03-03T00:00:00Z'),
        );
    });

    test('subtracts the offset of a before dependency from the start', () => {
        const target = entryScheduledAt(
            'design',
            at('2026-03-05T00:00:00Z'),
            at('2026-03-06T00:00:00Z'),
        );
        const limit = dependency({ edge: 'start', side: 'before' });
        expect(resolveIn(target, limit, state)).toEqual(
            at('2026-03-04T00:00:00Z'),
        );
    });

    test('counts an offset in a TimeSet as that TimeSet time only', () => {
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
        const target = entryScheduledAt(
            'design',
            at('2026-03-06T09:00:00Z'),
            friday,
        );
        const limit = dependency({
            offset: duration('PT8H'),
            offsetIn: 'office',
        });

        expect(resolveIn(target, limit, officeState)).toEqual(
            at('2026-03-09T17:00:00Z'),
        );
        expect(
            shiftByOffset(at('2026-03-09T17:00:00Z'), limit, officeState, -1),
        ).toEqual(at('2026-03-09T09:00:00Z'));
    });

    test('is undefined for an unscheduled target', () => {
        expect(
            resolveIn(
                { id: 'design', planned: [], scheduled: [] },
                dependency(),
                state,
            ),
        ).toBeUndefined();
    });

    test('is undefined for an unknown entry', () => {
        state.replaceAll([]);
        expect(resolveDependency(dependency(), state)).toBeUndefined();
    });
});

describe('resolvedDependencies', () => {
    test('pairs the resolving dependencies with their instants', () => {
        const state = new State({ timeZone: 'UTC' });
        state.replaceAll([
            entryScheduledAt(
                'design',
                at('2026-03-01T00:00:00Z'),
                at('2026-03-02T00:00:00Z'),
            ),
        ]);
        const resolving = dependency();
        const resolved = resolvedDependencies(
            [at('2026-03-10T00:00:00Z'), resolving, dependency({ ref: 'x' })],
            state,
        );
        expect(resolved).toHaveLength(1);
        expect(resolved[0].limit).toBe(resolving);
        expect(resolved[0].instant.toString()).toBe('2026-03-03T00:00:00Z');
    });
});

describe('shiftByOffset', () => {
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

    test('keeps the instant for a zero offset in a TimeSet', () => {
        const limit = dependency({
            offset: new Temporal.Duration(),
            offsetIn: 'office',
        });
        expect(shiftByOffset(saturday, limit, officeState, 1)).toEqual(
            saturday,
        );
    });

    test('counts an offset backwards in a TimeSet', () => {
        const limit = dependency({
            offset: duration('PT8H'),
            offsetIn: 'office',
        });
        expect(shiftByOffset(saturday, limit, officeState, -1)).toEqual(
            at('2026-03-06T09:00:00Z'),
        );
    });

    test('is undefined when the TimeSet has too little time', () => {
        const limit = dependency({
            offset: duration('PT1H'),
            offsetIn: 'never',
        });
        expect(shiftByOffset(saturday, limit, officeState, 1)).toBeUndefined();
        expect(shiftByOffset(saturday, limit, officeState, -1)).toBeUndefined();
    });

    test('is undefined for an unknown TimeSet or a non-exact offset', () => {
        const unknown = dependency({ offsetIn: 'holidays' });
        const monthly = dependency({ offset: duration('P1M') });
        expect(
            shiftByOffset(saturday, unknown, officeState, 1),
        ).toBeUndefined();
        expect(
            shiftByOffset(saturday, monthly, officeState, 1),
        ).toBeUndefined();
    });
});

describe('dependencyTypeFor', () => {
    const edgeAt = (edge, iso) => ({ edge, instant: at(iso) });
    const early = '2026-03-02T00:00Z';
    const late = '2026-03-05T00:00Z';

    test('end to start is earliest after, start to end latest before', () => {
        expect(
            dependencyTypeFor(edgeAt('end', late), edgeAt('start', early)),
        ).toEqual({ list: 'earliest', side: 'after' });
        expect(
            dependencyTypeFor(edgeAt('start', early), edgeAt('end', late)),
        ).toEqual({ list: 'latest', side: 'before' });
    });

    test.each(['start', 'end'])(
        '%s to the same edge goes by position, a head at the tail counting as later',
        (edge) => {
            expect(
                dependencyTypeFor(edgeAt(edge, early), edgeAt(edge, late)),
            ).toEqual({ list: 'earliest', side: 'after' });
            expect(
                dependencyTypeFor(edgeAt(edge, late), edgeAt(edge, early)),
            ).toEqual({ list: 'latest', side: 'before' });
            expect(
                dependencyTypeFor(edgeAt(edge, early), edgeAt(edge, early)),
            ).toEqual({ list: 'earliest', side: 'after' });
        },
    );
});
