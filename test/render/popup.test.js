import { describe, expect, test } from 'vitest';
import { popupPosition } from '../../src/render/popup.js';

const visible = { left: 0, top: 0, right: 500, bottom: 300 };
const size = { width: 150, height: 80 };

describe('popupPosition', () => {
    test('sits right of and just above the pointer when it fits', () => {
        expect(popupPosition({ x: 100, y: 100 }, size, visible)).toEqual({
            left: 110,
            top: 90,
        });
    });

    test('moves up to stay above the bottom of the visible part', () => {
        expect(popupPosition({ x: 100, y: 280 }, size, visible).top).toBe(220);
    });

    test('flips left of the pointer at the right edge', () => {
        expect(popupPosition({ x: 400, y: 100 }, size, visible).left).toBe(240);
    });

    test('follows the scrolled visible part', () => {
        const scrolled = { left: 1000, top: 50, right: 1500, bottom: 350 };
        expect(popupPosition({ x: 1000, y: 50 }, size, scrolled)).toEqual({
            left: 1010,
            top: 50,
        });
    });
});
