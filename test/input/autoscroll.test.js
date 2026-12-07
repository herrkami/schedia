import { describe, expect, test } from 'vitest';
import { autoScrollSpeed } from '../../src/input/autoscroll.js';

describe('autoScrollSpeed', () => {
    const width = 500;
    test('is negative and deepest at the left side', () => {
        expect(autoScrollSpeed(0, width)).toBe(-20);
        expect(autoScrollSpeed(20, width)).toBe(-10);
        expect(autoScrollSpeed(39, width)).toBeCloseTo(-0.5);
    });
    test('is 0 from the zone border to the middle', () => {
        expect(autoScrollSpeed(40, width)).toBe(0);
        expect(autoScrollSpeed(250, width)).toBe(0);
        expect(autoScrollSpeed(460, width)).toBe(0);
    });
    test('is positive and grows toward the right side', () => {
        expect(autoScrollSpeed(width - 1, width)).toBeCloseTo(19.5);
        expect(autoScrollSpeed(width - 20, width)).toBeCloseTo(10);
    });
    test('stays at the maximum beyond either side', () => {
        expect(autoScrollSpeed(-30, width)).toBe(-20);
        expect(autoScrollSpeed(width + 30, width)).toBe(20);
    });
});
