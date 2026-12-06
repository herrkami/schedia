import { describe, expect, test } from 'vitest';
import { springSettled, springStep } from '../../src/render/motion.js';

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

    test('a stalled frame stays bounded', () => {
        const next = springStep({ offset: 100, velocity: 0 }, 1000);
        expect(Math.abs(next.offset)).toBeLessThanOrEqual(100);
    });

    test('a state at rest at zero is springSettled and stays', () => {
        const rest = { offset: 0, velocity: 0 };
        expect(springSettled(rest)).toBe(true);
        expect(springStep(rest, 16)).toEqual(rest);
    });
});
