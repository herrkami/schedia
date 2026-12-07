// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mountGantt } from './dom.js';
import { Temporal } from '../../src/time/temporal_utils.js';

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

    test('a bar the preview moves starts at its old x and glides to the new', () => {
        const { gantt, bars, x } = mountChain();
        const [oldB, oldM] = [x('B'), x('M')];
        bars.showPreview(moveA(gantt, 1), 'A');
        const day =
            gantt.chart.viewport.dateToX(
                gantt.core.state
                    .entry('A')
                    .scheduled[0].start.add({ hours: 24 }),
            ) -
            gantt.chart.viewport.dateToX(
                gantt.core.state.entry('A').scheduled[0].start,
            );
        expect(x('B')).toBeCloseTo(oldB);
        expect(x('M')).toBeCloseTo(oldM);
        runFrames(100);
        expect(x('B')).toBeCloseTo(oldB + day);
        expect(x('M')).toBeCloseTo(oldM + day);
        expect(bars.motion.running).toBe(false);
    });

    test('a group the preview moves glides like a task', () => {
        const grouped = {
            ...chain,
            entries: [
                ...chain.entries,
                {
                    id: 'G',
                    kind: 'group',
                    start: { at: 'B.start' },
                    end: { at: 'M.end' },
                },
            ],
        };
        const { gantt, bars } = mountChain({}, grouped);
        const old = bars.restEdges('G');
        bars.showPreview(moveA(gantt, 1), 'A');
        const moved = bars.restEdges('G');
        expect(moved.start).toBeGreaterThan(old.start);
        expect(bars.shownEdges('G').start).toBeCloseTo(old.start);
        expect(bars.shownEdges('G').end).toBeCloseTo(old.end);
        expect(bars.motion.running).toBe(true);
        runFrames(100);
        expect(bars.shownEdges('G').start).toBeCloseTo(moved.start);
        expect(bars.shownEdges('G').end).toBeCloseTo(moved.end);
        expect(bars.motion.running).toBe(false);
    });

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

    test('ending a preview glides bars back from where it showed them', () => {
        const { gantt, bars, x } = mountChain();
        const oldB = x('B');
        bars.showPreview(moveA(gantt, 1), 'A');
        runFrames(100);
        const previewB = x('B');
        bars.endPreview([]);
        expect(x('B')).toBeCloseTo(previewB);
        runFrames(100);
        expect(x('B')).toBeCloseTo(oldB);
    });

    test('a release mid-glide keeps the shown x, then settles at the new rest', () => {
        const { gantt, bars, x } = mountChain();
        const oldB = x('B');
        const preview = moveA(gantt, 1);
        bars.showPreview(preview, 'A');
        runFrames(3);
        const midB = x('B');
        expect(midB).toBeGreaterThan(oldB);
        expect(bars.motion.running).toBe(true);

        const result = gantt.core.request(preview.edit);
        bars.endPreview(result.changed);
        expect(x('B')).toBeCloseTo(midB);
        runFrames(100);
        const restB = gantt.chart.viewport.dateToX(
            gantt.core.state.entry('B').scheduled[0].start,
        );
        expect(x('B')).toBeCloseTo(restB);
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

describe('the overdue shade', () => {
    const overdueSpec = {
        timeZone: 'UTC',
        entries: [
            {
                id: 'T',
                name: 'Draft',
                // 3d of slack before, for the drags earlier.
                start: { earliest: '2026-02-27' },
                placement: '+3d',
                effort: '4d',
                progress: 25,
            },
        ],
    };
    function overdueSetup() {
        const { gantt, wrapper } = mountGantt(overdueSpec, {
            now: '2026-03-04',
        });
        frames.length = 0;
        const rect = () =>
            wrapper.querySelector(
                '.bar-wrapper[data-id="T"] .overdue-effort rect',
            );
        const bar = () =>
            wrapper.querySelector('.bar-wrapper[data-id="T"] .bar');
        return { bars: gantt.chart.bars, rect, bar };
    }

    test('moves with the shown offset and keeps its right end at now', () => {
        const { bars, rect } = overdueSetup();
        const x = rect().getX();
        const right = x + rect().getWidth();
        bars.setDragOffset('T', { start: 30, end: 30 });
        expect(rect().getX()).toBe(x + 30);
        expect(rect().getX() + rect().getWidth()).toBeCloseTo(right);
        bars.setDragOffset('T', {});
        expect(rect().getX()).toBe(x);
        expect(rect().getWidth()).toBeCloseTo(right - x);
    });

    test('follows the progress offset and narrows by it', () => {
        const { bars, rect } = overdueSetup();
        const x = rect().getX();
        const width = rect().getWidth();
        bars.setDragOffset('T', { progress: 20 });
        expect(rect().getX()).toBe(x + 20);
        expect(rect().getWidth()).toBeCloseTo(width - 20);
        bars.setDragOffset('T', {});
        expect(rect().getX()).toBe(x);
    });

    test('ends at the shown bar end once that is before now, then hides', () => {
        const { bars, rect, bar } = overdueSetup();
        const nowX = rect().getX() + rect().getWidth();
        const shrink = bar().getEndX() - nowX + 10;
        bars.setDragOffset('T', { end: -shrink });
        expect(rect().getX() + rect().getWidth()).toBeCloseTo(bar().getEndX());
        expect(rect().getX() + rect().getWidth()).toBeCloseTo(nowX - 10);
        bars.setDragOffset('T', { end: -1000 });
        expect(rect().parentNode.getAttribute('display')).toBe('none');
        bars.setDragOffset('T', {});
        expect(rect().parentNode.getAttribute('display')).toBe('inline');
        expect(rect().getX() + rect().getWidth()).toBeCloseTo(nowX);
    });

    describe('in a magnetic drag', () => {
        const mouse = (type, x) =>
            new MouseEvent(type, { bubbles: true, offsetX: x, clientX: x });

        /** Drags T by `days` and reports the shade against the shown bar. */
        function dragBy(progress, days) {
            const spec = structuredClone(overdueSpec);
            spec.entries[0].progress = progress;
            const { gantt, wrapper } = mountGantt(spec, { now: '2026-03-04' });
            const { viewport } = gantt.chart;
            const xOf = (iso) => viewport.dateToX(Temporal.Instant.from(iso));
            const day = xOf('2026-03-03T00:00Z') - xOf('2026-03-02T00:00Z');
            const bar = wrapper.querySelector('.bar-wrapper[data-id="T"] .bar');
            const grab = bar.getX() + 5;
            bar.dispatchEvent(mouse('mousedown', grab));
            gantt.chart.$svg.dispatchEvent(
                mouse('mousemove', grab + days * day),
            );
            const mark = wrapper.querySelector(
                '.bar-wrapper[data-id="T"] .overdue-effort',
            );
            const rect = mark?.querySelector('rect');
            return {
                shown: mark?.getAttribute('display') === 'inline',
                right: rect && rect.getX() + rect.getWidth(),
                doneX: gantt.chart.bars.get('T').shownEdges().progress,
                nowX: xOf('2026-03-04T00:00Z'),
                label: mark?.querySelector('.overdue-effort-label').textContent,
            };
        }

        test('stays while the shown done end is before now', () => {
            for (const days of [0.5, 0.6]) {
                const { shown, right, doneX, nowX, label } = dragBy(25, days);
                expect(doneX).toBeLessThan(nowX);
                expect(shown).toBe(true);
                expect(right).toBeCloseTo(nowX);
                expect(label).toMatch(/overdue$/);
            }
        });

        test('hides once the shown done end passes now', () => {
            const { shown, doneX, nowX } = dragBy(25, 1.2);
            expect(doneX).toBeGreaterThan(nowX);
            expect(shown).toBe(false);
        });

        test('appears once the shown done end moves before now', () => {
            const { shown, right, doneX, nowX } = dragBy(75, -1.1);
            expect(doneX).toBeLessThan(nowX);
            expect(shown).toBe(true);
            expect(right).toBeCloseTo(nowX);
        });
    });
});
