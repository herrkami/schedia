import { describe, expect, test } from 'vitest';
import { shapeBox } from '../../src/render/bar.js';
import { dragEdit } from '../../src/render/bars.js';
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

describe('shapeBox', () => {
    const rect = { x: 10, y: 20, width: 30, height: 8 };

    test('a task or group draws its rect', () => {
        expect(shapeBox('task', rect)).toEqual(rect);
        expect(shapeBox('group', rect)).toEqual(rect);
    });

    test("a milestone's diamond reaches its half diagonal from the centre", () => {
        const side = 20 / Math.SQRT2;
        const square = {
            x: 50 - side / 2,
            y: 30 - side / 2,
            width: side,
            height: side,
        };
        const box = shapeBox('milestone', square);
        expect(box.x).toBeCloseTo(40);
        expect(box.y).toBeCloseTo(20);
        expect(box.width).toBeCloseTo(20);
        expect(box.height).toBeCloseTo(20);
    });
});
