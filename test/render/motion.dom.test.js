// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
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

test('a drag offset moves the bar and its arrows, and {} restores them', () => {
    const { bars, bar, arrow } = setup();
    const x = bar('A').getX();
    const d = arrow().getAttribute('d');

    bars.setDragOffset('A', { start: 30, end: 30 });
    expect(bar('A').getX()).toBe(x + 30);
    expect(arrow().getAttribute('d')).not.toBe(d);
    expect(bars.motion.running).toBe(false);

    bars.setDragOffset('A', {});
    expect(bar('A').getX()).toBe(x);
    expect(arrow().getAttribute('d')).toBe(d);
});

test('a resize offset widens the bar and keeps x', () => {
    const { bars, bar } = setup();
    const x = bar('A').getX();
    const width = bar('A').getWidth();
    bars.setDragOffset('A', { end: 20 });
    expect(bar('A').getX()).toBe(x);
    expect(bar('A').getWidth()).toBe(width + 20);
});

test('a glide approaches rest and stops the loop', () => {
    const { bars, bar } = setup();
    const x = bar('A').getX();
    bars.motion.glide('A', { start: 40, end: 40 });
    expect(bar('A').getX()).toBe(x + 40);
    expect(bars.motion.running).toBe(true);

    runFrames(3);
    expect(Math.abs(bar('A').getX() - x)).toBeLessThan(40);
    runFrames(100);
    expect(bar('A').getX()).toBe(x);
    expect(bars.motion.running).toBe(false);
    expect(frames).toHaveLength(0);
});

test('release springs the shown offsets to rest', () => {
    const { bars, bar } = setup();
    const x = bar('A').getX();
    bars.setDragOffset('A', { start: 25, end: 25 });
    bars.motion.release('A');
    runFrames(100);
    expect(bar('A').getX()).toBe(x);
    expect(bars.motion.running).toBe(false);
});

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

test('a move carries the progress end; a progress offset moves only it', () => {
    const { wrapper, bars, bar } = setup();
    const progress = wrapper.querySelector(
        '.bar-wrapper[data-id="A"] .bar-progress',
    );
    const [x, endX, width] = [
        progress.getX(),
        progress.getEndX(),
        progress.getWidth(),
    ];

    bars.setDragOffset('A', { start: 30, end: 30 });
    expect(progress.getX()).toBe(x + 30);
    expect(progress.getEndX()).toBe(endX + 30);
    expect(progress.getWidth()).toBe(width);

    bars.setDragOffset('A', { progress: 20 });
    expect(progress.getX()).toBe(x);
    expect(progress.getEndX()).toBe(endX + 20);
    expect(bar('A').getX()).toBe(x);
});
