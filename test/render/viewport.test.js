import { describe, expect, test } from 'vitest';
import Viewport from '../../src/render/viewport.js';
import { Temporal } from '../../src/time/temporal_utils.js';

const anchorDate = Temporal.Instant.from('2026-01-01T00:00:00Z');
const atPx = (viewport, px) =>
    anchorDate.add({ milliseconds: px * viewport.msPerPixel });
const MARGIN = 800;

describe('Viewport#fitRange', () => {
    test('keeps 10000 px per side for a small range', () => {
        const viewport = new Viewport({ anchorDate });
        viewport.fitRange(atPx(viewport, -100), atPx(viewport, 100), MARGIN);
        expect(viewport.svgCenterPx).toBe(10000);
        expect(viewport.getSvgWidthPx()).toBe(20000);
    });

    test('widens to the right for a far end', () => {
        const viewport = new Viewport({ anchorDate });
        viewport.fitRange(anchorDate, atPx(viewport, 60000), MARGIN);
        expect(viewport.getSvgWidthPx()).toBeGreaterThanOrEqual(
            60000 + MARGIN + viewport.svgCenterPx,
        );
    });

    test('moves the center right for a far start', () => {
        const viewport = new Viewport({ anchorDate });
        const start = atPx(viewport, -15000);
        viewport.fitRange(start, anchorDate, MARGIN);
        expect(viewport.svgCenterPx).toBeGreaterThanOrEqual(15000 + MARGIN);
        expect(viewport.dateToX(start)).toBeGreaterThanOrEqual(MARGIN);
        expect(viewport.dateToX(anchorDate)).toBe(viewport.svgCenterPx);
    });

    test('covers reports whether both ends lie inside with the margin', () => {
        const viewport = new Viewport({ anchorDate });
        viewport.fitRange(anchorDate, anchorDate, MARGIN);
        expect(viewport.covers(anchorDate, atPx(viewport, 5000), MARGIN)).toBe(
            true,
        );
        expect(viewport.covers(anchorDate, atPx(viewport, 9500), MARGIN)).toBe(
            false,
        );
    });
});
