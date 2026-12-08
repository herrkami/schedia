import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { Core } from '../../src/core/core.js';
import { scheduledEnd, scheduledStart } from '../../src/core/scheduled.js';
import { aim, dragSteps, stepToward } from '../../src/input/drag.js';

const NOW = Temporal.Instant.from('2026-01-01T00:00:00Z');
const day = (md) => Temporal.Instant.from(`2026-${md}T00:00:00Z`);

const edges = ({ start = {}, end = {} }) => ({
    start: { earliest: [], latest: [], ...start },
    end: { earliest: [], latest: [], ...end },
});

const entry = (
    id,
    { kind = 'task', effort = 'P1D', placement = null, ...limits } = {},
) => ({
    id,
    name: id,
    kind,
    placement,
    planned: [
        {
            id: `${id}#0`,
            effort: Temporal.Duration.from(kind === 'task' ? effort : 'PT0S'),
            ...edges(limits),
        },
    ],
    scheduled: [],
    progress: 0,
    display: {},
});

const dependency = (ref, edge, offset = 'PT0S', side = 'after') => ({
    ref,
    edge,
    side,
    offset: Temporal.Duration.from(offset),
    offsetIn: null,
});
const endOf = (ref, offset, side) => dependency(ref, 'end', offset, side);
const startOf = (ref, offset, side) => dependency(ref, 'start', offset, side);

const lateOrConflict = (problems) =>
    problems
        .filter(({ code }) => code === 'late' || code === 'conflict')
        .map(({ code, message }) => `${code}: ${message}`);

const dragTypeOf = (edit) => {
    if (edit.type === 'move') return 'move';
    return edit.from ? 'resize-left' : 'resize-right';
};

/**
 * Steps a drag toward where `edit` puts the dragged edge, requests the
 * accepted edit and returns where it stopped, its cause and the problems.
 */
function drag(entries, edit) {
    const core = new Core({ now: NOW, timeZone: 'UTC' });
    expect(
        lateOrConflict(core.load({ timeZone: 'UTC', entries }).problems),
    ).toEqual([]);
    const entry = core.state.entry(edit.id);
    const type = dragTypeOf(edit);
    const start =
        type === 'resize-right' ? scheduledEnd(entry) : scheduledStart(entry);
    const steps = dragSteps(type, entry, start);
    aim(steps, edit.from ?? edit.end);
    stepToward(steps, core);
    if (steps.accepted.edit) core.request(steps.accepted.edit);
    return {
        position: steps.accepted.position,
        cause: steps.refusal?.cause ?? null,
        problems: lateOrConflict(core.problems),
    };
}

describe('drag stops', () => {
    test('a resize start stops where an entry it pushes reaches its limit on the kept end', () => {
        const { position, cause, problems } = drag(
            [
                entry('L', {
                    start: { earliest: [day('03-02')] },
                    effort: 'P4D',
                }),
                entry('Y', {
                    start: { earliest: [startOf('L')] },
                    end: { latest: [endOf('L')] },
                    effort: 'P2D',
                }),
            ],
            { type: 'resize', id: 'L', from: day('03-05') },
        );
        expect(position).toEqual(day('03-04'));
        expect(cause).toEqual({ instant: day('03-06'), limit: endOf('L') });
        expect(problems).toEqual([]);
    });

    test('a resize start earlier stops at a limit on it whose holder its end pushes', () => {
        const limit = startOf('E2', 'P3D');
        const { position, cause, problems } = drag(
            [
                entry('E0', {
                    effort: 'P2D',
                    start: { earliest: [day('12-06')] },
                    end: { latest: [startOf('E3', 'P1D', 'before')] },
                }),
                entry('E1', { start: { earliest: [endOf('E0')] } }),
                entry('E2', {
                    effort: 'P2D',
                    end: {
                        earliest: [endOf('E0', 'P2D')],
                        latest: [day('12-27')],
                    },
                }),
                entry('E3', {
                    start: { earliest: [endOf('E2')] },
                    end: { latest: [limit, day('12-19')] },
                }),
            ],
            { type: 'resize', id: 'E2', from: day('12-01') },
        );
        expect(position).toEqual(day('12-08'));
        expect(cause).toEqual({ instant: day('12-10'), limit: endOf('E2') });
        expect(problems).toEqual([]);
    });

    test('a resize end later stops at a limit on an entry only a move would push', () => {
        const limit = endOf('E3', 'PT0S', 'before');
        const { position, cause, problems } = drag(
            [
                entry('E0', {
                    effort: 'P2D',
                    start: { earliest: [day('12-07')] },
                    end: { latest: [limit] },
                }),
                entry('E1', {
                    end: {
                        earliest: [startOf('E0', 'P1D')],
                        latest: [endOf('E3', 'P2D', 'before')],
                    },
                }),
                entry('E2', {
                    effort: 'P2D',
                    start: { earliest: [startOf('E1', 'P1D')] },
                    end: { earliest: [startOf('E1')] },
                }),
                entry('E3', {
                    kind: 'milestone',
                    start: {
                        earliest: [
                            day('12-07'),
                            startOf('E1', 'P2D'),
                            endOf('E1', 'P2D'),
                        ],
                    },
                }),
            ],
            { type: 'resize', id: 'E0', end: day('12-14') },
        );
        expect(position).toEqual(day('12-10'));
        expect(cause).toEqual({ instant: day('12-10'), limit });
        expect(problems).toEqual([]);
    });

    test("a resize end earlier stops at another entry's limit on it", () => {
        const limit = endOf('E3', 'P1D', 'before');
        const { position, cause, problems } = drag(
            [
                entry('E0', {
                    effort: 'P3D',
                    start: { earliest: [day('12-11')] },
                }),
                entry('E1', {
                    effort: 'P2D',
                    start: { earliest: [day('12-06'), endOf('E0', 'P2D')] },
                }),
                entry('E2', {
                    effort: 'P2D',
                    start: { earliest: [day('12-06'), endOf('E1', 'P1D')] },
                    end: { earliest: [endOf('E1', 'P1D')], latest: [limit] },
                }),
                entry('E3', {
                    effort: 'P2D',
                    start: { earliest: [day('12-06'), endOf('E1', 'P2D')] },
                    end: { latest: [endOf('E2', 'P2D')] },
                }),
            ],
            { type: 'resize', id: 'E3', end: day('12-15') },
        );
        expect(position).toEqual(day('12-22'));
        expect(cause).toEqual({ instant: day('12-20'), limit });
        expect(problems).toEqual([]);
    });

    test('a holder following the drag earlier stops where the entries it follows stop', () => {
        const limit = endOf('E0');
        const { position, cause, problems } = drag(
            [
                entry('E0', {
                    effort: 'P3D',
                    start: { earliest: [day('12-10')] },
                    end: { latest: [endOf('E1')] },
                }),
                entry('E1', {
                    start: { earliest: [day('12-10'), startOf('E0', 'P1D')] },
                    end: { earliest: [endOf('E0')] },
                }),
                entry('E2', {
                    start: {
                        earliest: [
                            day('12-11'),
                            startOf('E1', 'P1D'),
                            startOf('E0', 'P1D'),
                        ],
                    },
                }),
                entry('G', {
                    kind: 'group',
                    start: {
                        earliest: [startOf('E2')],
                        latest: [startOf('E2')],
                    },
                    end: { earliest: [endOf('E0')], latest: [limit] },
                }),
            ],
            { type: 'resize', id: 'E0', end: day('12-05') },
        );
        expect(position).toEqual(day('12-12'));
        expect(cause).toEqual({
            instant: day('12-12'),
            limit: startOf('E1', 'P1D'),
        });
        expect(problems).toEqual([]);
    });

    test('a group locked to an entry the drag pulls along does not stop it', () => {
        const locked = (edge) => ({
            earliest: [dependency('T', edge)],
            latest: [dependency('T', edge)],
        });
        const { position, cause, problems } = drag(
            [
                entry('Y', {
                    start: { earliest: [day('03-01')] },
                    placement: {
                        sign: 1,
                        duration: Temporal.Duration.from('P3D'),
                    },
                }),
                entry('T', { start: { earliest: [endOf('Y'), day('03-03')] } }),
                entry('G', {
                    kind: 'group',
                    start: locked('start'),
                    end: locked('end'),
                }),
            ],
            { type: 'move', id: 'Y', from: day('03-01') },
        );
        expect(position).toEqual(day('03-01'));
        expect(cause).toBe(null);
        expect(problems).toEqual([]);
    });
});
