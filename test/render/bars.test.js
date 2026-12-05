import { describe, expect, test } from 'vitest';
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
