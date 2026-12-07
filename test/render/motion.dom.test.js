// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mountGantt } from './dom.js';

const stateSpec = {
    timeZone: 'UTC',
    entries: [
        {
            id: 'A',
            name: 'A',
            start: { earliest: '2026-03-02' },
            effort: '3d',
            progress: 50,
        },
        {
            id: 'B',
            name: 'B',
            start: { earliest: '1d after A.end' },
            effort: '2d',
        },
    ],
};

let frames;
let nowMs;
let lastFrameId = 0;
beforeEach(() => {
    frames = [];
    nowMs = 0;
    vi.stubGlobal('requestAnimationFrame', (callback) => {
        frames.push({ id: ++lastFrameId, callback });
        return lastFrameId;
    });
    vi.stubGlobal('cancelAnimationFrame', (id) => {
        frames = frames.filter((frame) => frame.id !== id);
    });
});
afterEach(() => vi.unstubAllGlobals());

function runFrames(count) {
    for (let i = 0; i < count && frames.length; i++) {
        nowMs += 16;
        frames.splice(0).forEach(({ callback }) => callback(nowMs));
    }
}

function setup() {
    const { gantt, wrapper } = mountGantt(stateSpec);
    frames.length = 0;
    const bar = (id) =>
        wrapper.querySelector(`.bar-wrapper[data-id="${id}"] .bar`);
    const arrow = () => wrapper.querySelector('path[data-from="A"]');
    return { gantt, wrapper, bars: gantt.chart.bars, bar, arrow };
}

test('a render during a glide drops the motion and draws at rest', () => {
    const { gantt, bars, bar } = setup();
    const x = bar('A').getX();
    bars.motion.glide('A', { start: 40, end: 40 });
    gantt.chart.render();
    expect(bars.motion.running).toBe(false);
    runFrames(100);
    expect(frames).toHaveLength(0);
    expect(bar('A').getX()).toBe(x);
});

test('a refresh during motion returns every shifted bar to rest', () => {
    const { gantt, bars, bar } = setup();
    const x = bar('B').getX();
    bars.setDragOffset('B', { start: 30, end: 30 });
    gantt.chart.refresh(['A']);
    expect(bars.motion.running).toBe(false);
    expect(bar('B').getX()).toBe(x);
});

describe('glide previews', () => {
    const chain = {
        timeZone: 'UTC',
        entries: [
            {
                id: 'A',
                name: 'A',
                start: { earliest: '2026-03-02' },
                effort: '2d',
            },
            { id: 'B', start: { earliest: 'A.end' }, effort: '2d' },
            { id: 'M', kind: 'milestone', start: { earliest: 'B.end' } },
        ],
    };
    const moveA = (gantt, days) => {
        const from = gantt.core.state
            .entry('A')
            .scheduled[0].start.add({ hours: 24 * days });
        return gantt.core.preview({ type: 'move', id: 'A', from });
    };
    function mountChain(options, spec = chain) {
        const { gantt, wrapper } = mountGantt(spec, options);
        frames.length = 0;
        const x = (id) =>
            wrapper.querySelector(`.bar-wrapper[data-id="${id}"] .bar`).getX();
        return { gantt, bars: gantt.chart.bars, x };
    }

    test('the dragged bar does not glide', () => {
        const { gantt, bars, x } = mountChain();
        const oldA = x('A');
        bars.showPreview(moveA(gantt, 1), 'A');
        expect(x('A')).toBeGreaterThan(oldA);
        bars.showPreview(moveA(gantt, 2), 'A');
        expect(bars.shownEdges('A')).toEqual(bars.restEdges('A'));
    });

    test('with glide off the bars are at its new rest edges at once', () => {
        const { gantt, bars, x } = mountChain({ glide: false });
        const oldB = x('B');
        bars.showPreview(moveA(gantt, 1), 'A');
        expect(x('B')).toBeGreaterThan(oldB);
        expect(bars.motion.running).toBe(false);
    });

    test('a bar that left the preview has no stale span to glide from', () => {
        const { gantt, bars, x } = mountChain();
        bars.showPreview(moveA(gantt, 1), 'A');
        bars.showPreview(null);
        runFrames(100);
        const restB = x('B');
        bars.endPreview(['B']);
        expect(bars.motion.running).toBe(false);
        expect(x('B')).toBeCloseTo(restB);
    });
});
