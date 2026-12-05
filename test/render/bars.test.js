import { describe, expect, test } from 'vitest';
import { dragEdit } from '../../src/render/bars.js';
import { Core } from '../../src/core/index.js';
import { parseEntry } from '../../src/spec/index.js';
import { Temporal } from '../../src/time/temporal_utils.js';

const tz = 'Europe/Berlin';
const at = (iso) => Temporal.Instant.from(iso);

// 2026-03-28 local midnight, two days across the DST change on 2026-03-29.
function scheduledEntry() {
    const core = new Core({ timeZone: tz });
    const spec = { id: 'A', from: '2026-03-28', effort: '2d' };
    core.load({ timeZone: tz, entries: [parseEntry(spec, tz).entry] });
    return core.state.entry('A');
}

describe('dragEdit', () => {
    test('move sends the snapped start', () => {
        const from = at('2026-03-26T23:00:00Z');
        expect(dragEdit('move', scheduledEntry(), from, tz)).toEqual({
            type: 'move',
            id: 'A',
            from,
        });
    });

    test('left handle keeps the end across the DST change', () => {
        const from = at('2026-03-26T23:00:00Z');
        const edit = dragEdit('resize-left', scheduledEntry(), from, tz);
        expect(edit.type).toBe('resize');
        expect(edit.id).toBe('A');
        expect(edit.from).toBe(from);
        expect(edit.effort.toString()).toBe('P3DT1H');
    });

    test('right handle keeps the start across the DST change', () => {
        const end = at('2026-03-30T22:00:00Z');
        const edit = dragEdit('resize-right', scheduledEntry(), end, tz);
        expect(edit).toEqual({ type: 'resize', id: 'A', effort: edit.effort });
        expect(edit.effort.toString()).toBe('P3D');
    });
});
