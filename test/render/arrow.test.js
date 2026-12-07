import { describe, expect, test } from 'vitest';
import { edgePath } from '../../src/render/arrow.js';

const base = { curve: 5, margin: 18, turn: 24, head: 4 };
const path = (x1, y1, x2, y2) => edgePath({ x1, y1, x2, y2, ...base });
const head = ' m -4 -4 l 4 4 l -4 4';

describe('edgePath', () => {
    test('end to start runs from the source edge to the target edge', () => {
        const d = path(100, 20, 200, 80);
        expect(d.startsWith('M 100 20 H ')).toBe(true);
        expect(d.endsWith(`H 200${head}`)).toBe(true);
    });

    test('a start to start arrow to the right is the same S-curve', () => {
        const d = path(100, 80, 160, 20);
        expect(d.startsWith('M 100 80 H ')).toBe(true);
        expect(d.endsWith(`H 160${head}`)).toBe(true);
    });

    test('goes down or up by the row distance, less the arcs', () => {
        expect(path(100, 20, 200, 80)).toContain(' V 75 ');
        expect(path(100, 80, 200, 20)).toContain(' V 25 ');
    });

    test('the same row is a straight line', () => {
        expect(path(100, 20, 200, 20)).toBe(`M 100 20 H 200${head}`);
    });

    test('a target left of the source loops: leaves right, enters from the left', () => {
        const d = path(300, 20, 100, 80);
        expect(d.startsWith('M 300 20 H ')).toBe(true);
        expect(d.endsWith(`H 100${head}`)).toBe(true);
        const runs = [...d.matchAll(/H (-?[\d.]+)/g)].map((m) => +m[1]);
        expect(runs[0]).toBeGreaterThan(300);
        expect(runs[1]).toBeLessThan(100);
        expect(runs.at(-1)).toBe(100);
    });

    test('a start to start anchor to a target left of the source loops too', () => {
        const d = path(300, 80, 120, 20);
        expect(d.startsWith('M 300 80 H ')).toBe(true);
        expect(d.endsWith(`H 120${head}`)).toBe(true);
        expect(d).toMatch(/V 2\d/);
        const runs = [...d.matchAll(/H (-?[\d.]+)/g)].map((m) => +m[1]);
        expect(runs[0]).toBeGreaterThan(300);
        expect(runs[1]).toBeLessThan(120);
    });

    test('a target just right of the source (closer than two curves) loops', () => {
        const d = path(100, 20, 105, 80);
        const runs = [...d.matchAll(/H (-?[\d.]+)/g)].map((m) => +m[1]);
        expect(runs.length).toBe(3);
        expect(runs[1]).toBeLessThan(105);
    });
});
