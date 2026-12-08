import { describe, expect, test } from 'vitest';
import { offsetHint } from '../../src/render/offsets.js';
import { Temporal } from '../../src/time/temporal_utils.js';

const dependency = (overrides = {}) => ({
    ref: 'D',
    edge: 'end',
    side: 'after',
    offset: Temporal.Duration.from('P1D'),
    offsetIn: null,
    ...overrides,
});
describe('offsetHint', () => {
    const nameOf = (id) => ({ D: 'Design', L: 'Launch' })[id] ?? id;
    const entry = { name: 'Content', id: 'C' };

    test('names the limit and tells how to change the offset', () => {
        expect(
            offsetHint(entry, 'start', 'earliest', dependency(), 'UTC', nameOf),
        ).toBe(
            'Content starts at least 1d after end of Design. Shift-drag its offset handle to change the offset.',
        );
        const limit = dependency({ ref: 'L', edge: 'start', side: 'before' });
        expect(offsetHint(entry, 'end', 'latest', limit, 'UTC', nameOf)).toBe(
            'Content ends at least 1d before start of Launch. Shift-drag its offset handle to change the offset.',
        );
    });

    test('a latest limit after its dependency is at most', () => {
        const limit = dependency({ side: 'after' });
        expect(offsetHint(entry, 'end', 'latest', limit, 'UTC', nameOf)).toBe(
            'Content ends at most 1d after end of Design. Shift-drag its offset handle to change the offset.',
        );
    });
});
