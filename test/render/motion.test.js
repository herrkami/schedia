import { describe, expect, test } from 'vitest';
import {
    motionOptions,
    springSettled,
    springStep,
} from '../../src/render/motion.js';

describe('springStep', () => {
    test('settles within 30 frames with a slight overshoot', () => {
        let state = { offset: 100, velocity: 0 };
        let min = state.offset;
        let steps = 0;
        while (!springSettled(state) && steps < 30) {
            state = springStep(state, 16);
            min = Math.min(min, state.offset);
            steps++;
        }
        expect(springSettled(state)).toBe(true);
        expect(min).toBeLessThan(0);
        expect(min).toBeGreaterThan(-15);
    });

    test.each([1000, 32])('%i ms frames stay bounded and settle', (frameMs) => {
        let state = { offset: 100, velocity: 0 };
        for (let i = 0; i < 100; i++) {
            state = springStep(state, frameMs);
            expect(Math.abs(state.offset)).toBeLessThanOrEqual(100);
        }
        expect(springSettled(state)).toBe(true);
    });

    test('a state at rest at zero is settled and stays', () => {
        const rest = { offset: 0, velocity: 0 };
        expect(springSettled(rest)).toBe(true);
        expect(springStep(rest, 16)).toEqual(rest);
    });
});

describe('motionOptions', () => {
    const options = { drag_snap: 'magnetic', drag_rubber: true, glide: true };

    test('reduced motion steps and stops gliding', () => {
        expect(motionOptions(options, true)).toEqual({
            snap: 'step',
            rubber: true,
            glide: false,
        });
    });

    test("drag_snap 'step' stops gliding", () => {
        expect(
            motionOptions({ ...options, drag_snap: 'step' }, false),
        ).toEqual({ snap: 'step', rubber: true, glide: false });
    });

    test('passes the options through otherwise', () => {
        expect(motionOptions(options, false)).toEqual({
            snap: 'magnetic',
            rubber: true,
            glide: true,
        });
    });
});
