import { describe, expect, test } from 'vitest';
import {
    aim,
    dragEdit,
    dragSteps,
    dragShiftPx,
    isClick,
    stepToward,
} from '../../src/input/drag.js';
import { rubberBand } from '../../src/input/feel.js';
import { Temporal } from '../../src/time/temporal_utils.js';

const at = (iso) => Temporal.Instant.from(iso);

describe('dragEdit', () => {
    const entry = { id: 'A' };

    test('move sends the snapped start', () => {
        const from = at('2026-03-26T23:00:00Z');
        expect(dragEdit('move', entry, from)).toEqual({
            type: 'move',
            id: 'A',
            from,
        });
    });

    test('dragEdit sends instants', () => {
        expect(
            dragEdit('resize-right', entry, at('2026-03-31T00:00Z')),
        ).toEqual({ type: 'resize', id: 'A', end: at('2026-03-31T00:00Z') });
        expect(dragEdit('resize-left', entry, at('2026-03-28T12:00Z'))).toEqual(
            { type: 'resize', id: 'A', from: at('2026-03-28T12:00Z') },
        );
    });
});

describe('dragEdit by kind', () => {
    const instant = at('2026-03-28T12:00Z');

    test('a group sends no edit', () => {
        const group = { id: 'G', kind: 'group' };
        for (const type of ['move', 'resize-left', 'resize-right'])
            expect(dragEdit(type, group, instant)).toBe(null);
    });

    test('a milestone moves but sends no resize', () => {
        const milestone = { id: 'M', kind: 'milestone' };
        expect(dragEdit('move', milestone, instant)).toEqual({
            type: 'move',
            id: 'M',
            from: instant,
        });
        expect(dragEdit('resize-left', milestone, instant)).toBe(null);
        expect(dragEdit('resize-right', milestone, instant)).toBe(null);
    });
});

describe('dragEdit for time drags', () => {
    const instant = at('2026-03-28T00:00Z');
    const task = { id: 'A', kind: 'task' };

    test('each time type writes its edge', () => {
        for (const [type, edge] of [
            ['time-start', 'start'],
            ['time-end', 'end'],
            ['time-both', 'both'],
        ])
            expect(dragEdit(type, task, instant)).toEqual({
                type: 'time',
                id: 'A',
                edge,
                instant,
            });
    });

    test('a milestone writes its time from either handle or a whole drag, a group never', () => {
        const milestone = { id: 'M', kind: 'milestone' };
        for (const type of ['time-start', 'time-end', 'time-both'])
            expect(dragEdit(type, milestone, instant)?.type).toBe('time');
        expect(dragEdit('time-both', { id: 'G', kind: 'group' }, instant)).toBe(
            null,
        );
    });
});

describe('isClick', () => {
    const point = (clientX, clientY) => ({ clientX, clientY });

    test('a release within the drag threshold is a click', () => {
        expect(isClick(point(100, 50), point(100, 50))).toBe(true);
        expect(isClick(point(100, 50), point(106, 58))).toBe(true);
    });

    test('a release after a drag is not a click', () => {
        expect(isClick(point(100, 50), point(140, 50))).toBe(false);
        expect(isClick(point(100, 50), point(100, 61))).toBe(false);
    });

    test('a release without a press on the bar is not a click', () => {
        expect(isClick(null, point(100, 50))).toBe(false);
    });
});

describe('dragEdit for progress', () => {
    test('sends the progress of a task', () => {
        expect(dragEdit('progress', { id: 'A', kind: 'task' }, 40)).toEqual({
            type: 'progress',
            id: 'A',
            progress: 40,
        });
    });

    test('a milestone or group sends none', () => {
        expect(dragEdit('progress', { id: 'M', kind: 'milestone' }, 40)).toBe(
            null,
        );
        expect(dragEdit('progress', { id: 'G', kind: 'group' }, 40)).toBe(null);
    });
});

describe('dragShiftPx', () => {
    test('is the distance from the drawn x while not clamped', () => {
        expect(
            dragShiftPx({ x: 130, drawnX: 100, clamped: false, rubber: true }),
        ).toBe(30);
    });

    test('is damped while clamped, with the rubber band', () => {
        expect(
            dragShiftPx({ x: 10, drawnX: 100, clamped: true, rubber: true }),
        ).toBe(rubberBand(-90));
    });

    test('is 0 while clamped, without the rubber band', () => {
        expect(
            dragShiftPx({ x: 10, drawnX: 100, clamped: true, rubber: false }),
        ).toBe(0);
    });
});

describe('stepToward', () => {
    const day = (n) => at(`2026-03-${String(n).padStart(2, '0')}T00:00Z`);
    const days = (positions) =>
        positions.map((position) => position.toString().slice(8, 10));

    /** Steps of a day; `refusedDays` refuse the step that asks for them. */
    function stubCore(refusedDays = []) {
        const checked = [];
        return {
            checked,
            step: (instant, direction) =>
                instant.add({ hours: 24 * direction }),
            preview(edit) {
                const position = edit.from ?? edit.end;
                checked.push(position);
                const refused = refusedDays.some((n) =>
                    day(n).equals(position),
                );
                const cause = { instant: position, limit: null };
                return {
                    granted: true,
                    edit,
                    entries: new Map(),
                    refusal: refused ? { cause } : null,
                };
            },
        };
    }

    const dragOf = (startDay, type = 'move') =>
        dragSteps(type, { id: 'A' }, day(startDay));

    test('stops at the first refused step, though a later step passes', () => {
        const core = stubCore([4]);
        const drag = dragOf(2);
        aim(drag, day(6));
        expect(stepToward(drag, core)).toBe(false);
        expect(days(core.checked)).toEqual(['03', '04']);
        expect(drag.accepted.position).toEqual(day(3));
        expect(drag.accepted.edit).toEqual({
            type: 'move',
            id: 'A',
            from: day(3),
        });
        expect(drag.refusal.cause.instant).toEqual(day(4));
    });

    test('a jump of five steps checks all five', () => {
        const core = stubCore();
        const drag = dragOf(2);
        aim(drag, day(7));
        stepToward(drag, core);
        expect(days(core.checked)).toEqual(['03', '04', '05', '06', '07']);
        expect(drag.accepted.position).toEqual(day(7));
        expect(drag.refusal).toBe(null);
    });

    test('resumes when the target moves back, and returns to the start unchecked', () => {
        const core = stubCore([5]);
        const drag = dragOf(2);
        aim(drag, day(6));
        stepToward(drag, core);
        expect(drag.accepted.position).toEqual(day(4));

        aim(drag, day(3));
        expect(drag.refusal).toBe(null);
        stepToward(drag, core);
        expect(drag.accepted.position).toEqual(day(3));

        core.checked.length = 0;
        aim(drag, day(2));
        stepToward(drag, core);
        expect(core.checked).toEqual([]);
        expect(drag.accepted).toEqual({
            position: day(2),
            edit: null,
            preview: null,
        });
    });

    test('a refusal stands while the target stays', () => {
        const core = stubCore([3]);
        const drag = dragOf(2);
        aim(drag, day(4));
        stepToward(drag, core);
        aim(drag, day(4));
        stepToward(drag, core);
        expect(days(core.checked)).toEqual(['03']);
        expect(drag.refusal).not.toBe(null);
    });

    test('the budget runs at least one check, the rest checks at once', () => {
        const core = stubCore();
        const drag = dragOf(2);
        aim(drag, day(5));
        expect(stepToward(drag, core, 0, () => 1)).toBe(true);
        expect(days(core.checked)).toEqual(['03']);

        expect(stepToward(drag, core)).toBe(false);
        expect(days(core.checked)).toEqual(['03', '04', '05']);
        expect(drag.accepted.edit).toEqual({
            type: 'move',
            id: 'A',
            from: day(5),
        });
    });

    test('a rejected step is refused', () => {
        const drag = dragOf(2);
        const rejection = { code: 'invalid-edit', message: 'no', ids: ['A'] };
        const core = {
            step: (instant, direction) =>
                instant.add({ hours: 24 * direction }),
            preview: () => ({ granted: false, rejection }),
        };
        aim(drag, day(1));
        stepToward(drag, core);
        expect(drag.accepted.position).toEqual(day(2));
        expect(drag.refusal).not.toBe(null);
    });

    test('a resize held at its minimum length is refused', () => {
        const drag = dragOf(5, 'resize-left');
        const core = {
            step: (instant, direction) =>
                instant.add({ hours: 24 * direction }),
            // The end is on the 7th: the start stays a step before it.
            preview: (edit) => ({
                granted: true,
                edit: { ...edit, from: day(6) },
                entries: new Map(),
                refusal: null,
            }),
        };
        aim(drag, day(8));
        stepToward(drag, core);
        expect(drag.accepted.position).toEqual(day(6));
        expect(drag.refusal).not.toBe(null);
    });
});

describe('offset drags', () => {
    const dependencyKey = {
        id: 'B',
        edge: 'start',
        list: 'earliest',
        ref: { id: 'A', edge: 'end' },
    };
    const offset = Temporal.Duration.from({ days: 2 });

    test('dragEdit sends the offset of the dependency', () => {
        expect(
            dragEdit(
                'offset',
                { id: 'B', kind: 'task' },
                offset,
                dependencyKey,
            ),
        ).toEqual({ type: 'offset', ...dependencyKey, offset });
    });

    test('a milestone sends an offset, a group none', () => {
        const milestone = { id: 'B', kind: 'milestone' };
        expect(
            dragEdit('offset', milestone, offset, dependencyKey).offset,
        ).toBe(offset);
        expect(
            dragEdit(
                'offset',
                { id: 'B', kind: 'group' },
                offset,
                dependencyKey,
            ),
        ).toBe(null);
    });

    test('steps with the dependency key and sends the offset the core measures there', () => {
        const day = (n) => at(`2026-03-0${n}T00:00Z`);
        const stepped = [];
        const core = {
            step(instant, direction, by) {
                stepped.push(by);
                return instant.add({ hours: 24 * direction });
            },
            offsetAt: (by, instant) =>
                Temporal.Duration.from({
                    days:
                        (instant.epochMilliseconds - day(1).epochMilliseconds) /
                        86400000,
                }),
            preview: (edit) => ({
                granted: true,
                edit,
                entries: new Map(),
                refusal: null,
            }),
        };
        const drag = dragSteps('offset', { id: 'B' }, day(2), dependencyKey);
        aim(drag, day(4));
        stepToward(drag, core);
        expect(stepped).toEqual([dependencyKey, dependencyKey]);
        expect(drag.accepted.edit).toEqual({
            type: 'offset',
            ...dependencyKey,
            offset: Temporal.Duration.from({ days: 3 }),
        });
    });
});
