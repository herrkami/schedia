import { describe, expect, test } from 'vitest';
import { settled, springStep } from '../../src/render/motion.js';

describe('springStep', () => {
    test('settles within 30 frames with a slight overshoot', () => {
        let state = { offset: 100, velocity: 0 };
        let min = state.offset;
        let steps = 0;
        while (!settled(state) && steps < 30) {
            state = springStep(state, 16);
            min = Math.min(min, state.offset);
            steps++;
        }
        expect(settled(state)).toBe(true);
        expect(min).toBeLessThan(0);
        expect(min).toBeGreaterThan(-15);
    });

    test('a state at rest at zero is settled and stays', () => {
        const rest = { offset: 0, velocity: 0 };
        expect(settled(rest)).toBe(true);
        expect(springStep(rest, 16)).toEqual(rest);
    });
});
