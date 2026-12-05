import { expect, test } from 'vitest';
import * as api from '../src/index.js';

test('the public API exports the time set pieces', () => {
    for (const name of ['TimeSet', 'parseTimeSets', 'formatTimeSets']) {
        expect(api[name]).toBeDefined();
    }
});
