import { describe, expect, test } from 'vitest';
import { dragEdit, dragOffsetPx, isClick } from '../../src/input/drag.js';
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

describe('dragOffsetPx', () => {
    test('is the distance from the drawn x while not clamped', () => {
        expect(
            dragOffsetPx({ x: 130, drawnX: 100, clamped: false, rubber: true }),
        ).toBe(30);
    });

    test('is damped while clamped, with the rubber band', () => {
        expect(
            dragOffsetPx({ x: 10, drawnX: 100, clamped: true, rubber: true }),
        ).toBe(rubberBand(-90));
    });

    test('is 0 while clamped, without the rubber band', () => {
        expect(
            dragOffsetPx({ x: 10, drawnX: 100, clamped: true, rubber: false }),
        ).toBe(0);
    });
});
