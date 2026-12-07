import { describe, expect, test } from 'vitest';
import { replaceClasses } from '../../src/render/bar.js';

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
