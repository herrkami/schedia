import { describe, expect, test } from 'vitest';
import { replaceClasses, shapeBox } from '../../src/render/bar.js';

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

describe('replaceClasses', () => {
    const classListOf = (...names) => {
        const set = new Set(names);
        return {
            set,
            add: (...added) => added.forEach((name) => set.add(name)),
            remove: (...removed) => removed.forEach((name) => set.delete(name)),
        };
    };

    test('swaps the previous custom classes for the next', () => {
        const classList = classListOf('bar-wrapper', 'critical', 'old');
        expect(replaceClasses(classList, ['old'], 'new other')).toEqual([
            'new',
            'other',
        ]);
        expect([...classList.set]).toEqual([
            'bar-wrapper',
            'critical',
            'new',
            'other',
        ]);
    });

    test('clearing keeps the other classes', () => {
        const classList = classListOf('bar-wrapper', 'active', 'old');
        expect(replaceClasses(classList, ['old'], undefined)).toEqual([]);
        expect([...classList.set]).toEqual(['bar-wrapper', 'active']);
    });
});
