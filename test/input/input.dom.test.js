// @vitest-environment happy-dom
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mountGantt } from '../render/dom.js';
import { Temporal } from '../../src/time/temporal_utils.js';

const stateSpec = {
    timeZone: 'UTC',
    timeSets: { weekend: { weekly: { sat: [['00:00', '24:00']] } } },
    entries: [
        {
            id: 'T',
            name: 'Task',
            start: { earliest: '2026-03-02' },
            effort: '3d',
        },
    ],
};
const options = {
    highlights: [{ timeSet: 'weekend', color: 'red', label: 'Weekend' }],
};

const mouse = (type, init) => new MouseEvent(type, { bubbles: true, ...init });

function mount() {
    const { gantt, wrapper } = mountGantt(stateSpec, options);
    const events = [];
    for (const name of ['hover', 'click', 'double_click', 'change'])
        gantt.on(name, (payload) => events.push({ name, payload }));
    const bar = wrapper.querySelector('.bar-wrapper[data-id="T"] .bar');
    return { gantt, wrapper, events, bar };
}

afterEach(() => vi.useRealTimers());

describe('pointer input', () => {
    test('hover, click and double click reach the host with the entry', () => {
        const { events, bar } = mount();
        bar.dispatchEvent(mouse('mouseover'));
        bar.dispatchEvent(mouse('click'));
        bar.dispatchEvent(mouse('dblclick'));
        expect(
            events.map(({ name, payload }) => [name, payload.entry.id]),
        ).toEqual([
            ['hover', 'T'],
            ['click', 'T'],
            ['double_click', 'T'],
        ]);
    });

    test('a double click right after a drop opens nothing', () => {
        const { gantt, events, bar } = mount();
        const x = (iso) =>
            gantt.chart.viewport.dateToX(Temporal.Instant.from(iso));
        const grab = x('2026-03-03T00:00Z');
        const drop = grab + x('2026-03-05T00:00Z') - x('2026-03-03T00:00Z');
        const at = (offsetX) => ({ offsetX, clientX: offsetX });
        bar.dispatchEvent(mouse('mousedown', at(grab)));
        gantt.chart.$svg.dispatchEvent(mouse('mousemove', at(drop)));
        gantt.chart.$svg.dispatchEvent(mouse('mouseup', at(drop)));
        expect(events.map(({ name }) => name)).toEqual(['change']);

        bar.dispatchEvent(mouse('dblclick'));
        expect(events.map(({ name }) => name)).toEqual(['change']);
    });

    test('entering a bar shows its date highlight after a delay', () => {
        vi.useFakeTimers();
        const { wrapper, bar } = mount();
        const highlight = wrapper.querySelector('.date-range-highlight');
        bar.dispatchEvent(mouse('mouseover'));
        expect(highlight.classList.contains('hide')).toBe(true);
        vi.advanceTimersByTime(200);
        expect(highlight.classList.contains('hide')).toBe(false);

        bar.dispatchEvent(mouse('mouseout'));
        expect(highlight.classList.contains('hide')).toBe(true);
    });

    test('entering a highlight shade shows its label after a delay', () => {
        vi.useFakeTimers();
        const { gantt, wrapper } = mount();
        // happy-dom has no layout, so the scroll buffer holds no shades.
        gantt.chart.grid.renderRange(
            Temporal.Instant.from('2026-03-01T00:00Z'),
            Temporal.Instant.from('2026-03-15T00:00Z'),
        );
        const shade = wrapper.querySelector('.highlight-shade');
        const label = () => wrapper.querySelector('.show');
        shade.dispatchEvent(mouse('mouseover'));
        vi.advanceTimersByTime(300);
        expect(label()?.textContent).toBe('Weekend');

        shade.dispatchEvent(mouse('mouseout'));
        expect(label()).toBe(null);
    });
});

describe('scroll input', () => {
    test('the adjust button scrolls to the target the chart set', () => {
        const { gantt, wrapper } = mount();
        const scrollTo = vi.spyOn(gantt.chart.$container, 'scrollTo');
        gantt.chart.adjustTargetPx = 123;
        wrapper.querySelector('.adjust').dispatchEvent(mouse('click'));
        expect(scrollTo).toHaveBeenCalledWith({
            left: 123,
            behavior: 'smooth',
        });
    });
});

describe('drag feel', () => {
    const chain = {
        timeZone: 'UTC',
        entries: [
            {
                id: 'A',
                name: 'A',
                start: { earliest: '2026-03-02' },
                effort: '3d',
                progress: 50,
            },
            { id: 'B', name: 'B', start: { earliest: 'A.end' }, effort: '2d' },
        ],
    };

    let frames;
    // Unique across tests: charts of earlier tests may still cancel theirs.
    let lastId = 0;
    beforeEach(() => {
        frames = [];
        vi.stubGlobal('requestAnimationFrame', (callback) => {
            frames.push({ id: ++lastId, callback });
            return lastId;
        });
        vi.stubGlobal('cancelAnimationFrame', (id) => {
            frames = frames.filter((frame) => frame.id !== id);
        });
    });
    afterEach(() => vi.unstubAllGlobals());

    function runFrames(count = 100) {
        for (let i = 1; i <= count && frames.length; i++)
            frames.splice(0).forEach(({ callback }) => callback(i * 16));
    }

    function mountChain(options) {
        const { gantt, wrapper } = mountGantt(chain, options);
        const { viewport } = gantt.chart;
        const svg = gantt.chart.$svg;
        const bar = (id) =>
            wrapper.querySelector(`.bar-wrapper[data-id="${id}"] .bar`);
        const handle = (id, kind) =>
            wrapper.querySelector(
                `.bar-wrapper[data-id="${id}"] .handle.${kind}`,
            );
        const progress = () =>
            wrapper.querySelector('.bar-wrapper[data-id="A"] .bar-progress');
        const snapX = (x) =>
            viewport.dateToX(gantt.core.snap(viewport.xToDate(x)));
        const day =
            viewport.dateToX(Temporal.Instant.from('2026-03-03T00:00Z')) -
            viewport.dateToX(Temporal.Instant.from('2026-03-02T00:00Z'));
        const at = (offsetX) => ({ offsetX, clientX: offsetX });
        const press = (element, x) =>
            element.dispatchEvent(mouse('mousedown', at(x)));
        const moveTo = (x) => svg.dispatchEvent(mouse('mousemove', at(x)));
        const release = (x) => svg.dispatchEvent(mouse('mouseup', at(x)));
        return {
            gantt,
            wrapper,
            motion: gantt.chart.bars.motion,
            bar,
            handle,
            progress,
            snapX,
            day,
            press,
            moveTo,
            release,
        };
    }

    test('a move shows the bar between snap points, the dependent snapped', () => {
        const { bar, snapX, day, press, moveTo } = mountChain();
        const [a, b] = [bar('A').getX(), bar('B').getX()];
        press(bar('A'), a);
        moveTo(a + day / 2 + 10);
        runFrames();
        expect(bar('A').getX()).not.toBeCloseTo(snapX(bar('A').getX()));
        expect(bar('A').getX()).toBeGreaterThan(a);
        expect(bar('A').getX()).toBeLessThan(a + day);
        expect(bar('B').getX()).toBeCloseTo(b + day);
    });

    test("drag_snap 'step' keeps the bar on snap points", () => {
        const { motion, bar, day, press, moveTo } = mountChain({
            drag_snap: 'step',
        });
        const a = bar('A').getX();
        press(bar('A'), a);
        moveTo(a + day / 2 + 10);
        expect(bar('A').getX()).toBeCloseTo(a + day);
        expect(motion._moving.has('A')).toBe(false);
    });

    test('a drag past an anchor rubber-bands, then settles at the limit', () => {
        const { wrapper, motion, bar, day, press, moveTo, release } =
            mountChain();
        const limit = bar('B').getX();
        const overshoot = 2 * day;
        press(bar('B'), limit);
        moveTo(limit - overshoot);
        expect(wrapper.querySelector('.drag-limit')).not.toBe(null);
        const shown = bar('B').getX();
        expect(shown).toBeLessThan(limit);
        expect(limit - shown).toBeLessThan(overshoot);

        release(limit - overshoot);
        expect(bar('B').getX()).toBeCloseTo(shown);
        runFrames();
        expect(bar('B').getX()).toBeCloseTo(limit);
        expect(motion.running).toBe(false);
    });

    test('a release settles the bar from where it was shown onto the result', () => {
        const { motion, bar, day, press, moveTo, release } = mountChain();
        const a = bar('A').getX();
        press(bar('A'), a);
        moveTo(a + day / 2 + 10);
        runFrames();
        const shown = bar('A').getX();
        expect(shown).not.toBeCloseTo(a + day);
        release(a + day / 2 + 10);
        expect(bar('A').getX()).toBeCloseTo(shown);
        expect(motion.running).toBe(true);
        runFrames();
        expect(bar('A').getX()).toBeCloseTo(a + day);
        expect(motion.running).toBe(false);
    });

    test('a resize-right drag widens the bar continuously', () => {
        const { bar, handle, press, moveTo } = mountChain();
        const end = bar('A').getX() + bar('A').getWidth();
        press(handle('A', 'right'), end);
        const widths = [];
        for (let dx = 12; dx <= 40; dx += 4) {
            moveTo(end + dx);
            widths.push(bar('A').getWidth());
        }
        for (let i = 1; i < widths.length; i++)
            expect(widths[i]).toBeGreaterThan(widths[i - 1]);
    });

    test('a progress drag moves the progress end continuously', () => {
        const { handle, progress, press, moveTo } = mountChain();
        const end = progress().getEndX();
        press(handle('A', 'progress'), end);
        const ends = [];
        for (let dx = 0.25; dx <= 3; dx += 0.25) {
            moveTo(end + dx);
            ends.push(progress().getEndX());
        }
        for (let i = 1; i < ends.length; i++)
            expect(ends[i]).toBeGreaterThan(ends[i - 1]);
    });
});

describe('layers', () => {
    const importsOf = (dir) =>
        readdirSync(`src/${dir}`).flatMap((file) =>
            [
                ...readFileSync(`src/${dir}/${file}`, 'utf8').matchAll(
                    /from '([^']+)'/g,
                ),
            ].map(([, path]) => path),
        );

    test.each(['render', 'core', 'spec', 'time'])(
        '%s never imports input',
        (dir) => {
            expect(importsOf(dir).filter((p) => p.includes('input'))).toEqual(
                [],
            );
        },
    );
});
