// @vitest-environment happy-dom
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mountGantt } from '../render/dom.js';
import { Temporal } from '../../src/time/temporal_utils.js';
import { progressEnd } from '../../src/render/progress.js';
import {
    PROGRESS_HANDLE_INSET,
    ZERO_GAP_HANDLE_DISTANCE,
} from '../../src/render/bar.js';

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

/** The horizontal span of a handle or bar rect. */
function box(element) {
    if (element.tagName === 'circle') {
        const [cx, r] = ['cx', 'r'].map((a) => +element.getAttribute(a));
        return [cx - r, cx + r];
    }
    const x = +element.getAttribute('x');
    return [x, x + +element.getAttribute('width')];
}
const overlap = ([a1, a2], [b1, b2]) => a1 < b2 && b1 < a2;
const right = (element) =>
    +element.getAttribute('x') + +element.getAttribute('width');
const middle = (element) =>
    +element.getAttribute('x') + +element.getAttribute('width') / 2;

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

    const weekdays = {
        ...chain,
        timeSets: {
            weekdays: {
                weekly: Object.fromEntries(
                    ['mon', 'tue', 'wed', 'thu', 'fri'].map((day) => [
                        day,
                        [['00:00', '24:00']],
                    ]),
                ),
            },
        },
        availability: 'weekdays',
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
    // Step checks never run out of their frame's budget, however slow the
    // machine: a move checks all its steps at once.
    beforeEach(() => vi.spyOn(performance, 'now').mockReturnValue(0));
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    function runFrames(count = 100) {
        for (let i = 1; i <= count && frames.length; i++)
            frames.splice(0).forEach(({ callback }) => callback(i * 16));
    }

    function mountChain(options, spec = chain) {
        const { gantt, wrapper } = mountGantt(spec, options);
        const { viewport } = gantt.chart;
        const svg = gantt.chart.$svg;
        const bar = (id) =>
            wrapper.querySelector(`.bar-wrapper[data-id="${id}"] .bar`);
        const handle = (id, kind) =>
            wrapper.querySelector(
                `.bar-wrapper[data-id="${id}"] .handle.${kind}`,
            );
        const progress = (id = 'A') =>
            wrapper.querySelector(
                `.bar-wrapper[data-id="${id}"] .bar-progress`,
            );
        const snapX = (x) =>
            viewport.dateToX(gantt.core.snap(viewport.xToDate(x)));
        const day =
            viewport.dateToX(Temporal.Instant.from('2026-03-03T00:00Z')) -
            viewport.dateToX(Temporal.Instant.from('2026-03-02T00:00Z'));
        const xOf = (instant) => viewport.dateToX(instant);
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
            xOf,
            day,
            press,
            moveTo,
            release,
        };
    }

    describe('scrolling', () => {
        // A 500 px wide container scrolled so that bar A starts at its x 250,
        // with `range` px left to scroll right; A is grabbed there.
        function grabInBox(options, range = Infinity) {
            const chart = mountChain(options);
            const container = chart.gantt.chart.$container;
            const a = chart.bar('A').getX();
            let left = a - 250;
            vi.spyOn(container, 'clientWidth', 'get').mockReturnValue(500);
            container.getBoundingClientRect = () => ({ left: 0, width: 500 });
            Object.defineProperty(container, 'scrollLeft', {
                configurable: true,
                get: () => left,
                set: (value) => {
                    left = Math.max(0, Math.min(a - 250 + range, value));
                },
            });
            chart.press(chart.bar('A'), 250);
            chart.moveTo(280);
            return { ...chart, container, scrolled: () => left - (a - 250) };
        }
        const hidesScrollbars = (chart) =>
            chart.$container.classList.contains('hide-scrollbars');

        test('scrollbars are hidden unless the option asks for them', () => {
            expect(hidesScrollbars(mountChain().gantt.chart)).toBe(true);
            const { gantt } = mountChain({ scrollbars: true });
            expect(hidesScrollbars(gantt.chart)).toBe(false);
            gantt.updateOptions({ scrollbars: false });
            expect(hidesScrollbars(gantt.chart)).toBe(true);
        });

        test('a pointer held near the right side scrolls and the preview follows clientX + scrollLeft', () => {
            const box = grabInBox({ drag_snap: 'step' });
            const { container, bar, snapX, moveTo, release, scrolled } = box;
            moveTo(495);
            runFrames(5);
            expect(scrolled()).toBeGreaterThan(50);
            expect(bar('A').getX()).toBeCloseTo(
                snapX(495 + container.scrollLeft),
            );

            release(495);
            const stopped = scrolled();
            runFrames(5);
            expect(scrolled()).toBe(stopped);
        });

        test('a pointer past the right side scrolls at the maximum speed', () => {
            const { moveTo, scrolled } = grabInBox();
            moveTo(800);
            runFrames(3);
            expect(scrolled()).toBe(60);
        });

        test('a pointer at the left side scrolls back', () => {
            const { moveTo, scrolled } = grabInBox();
            moveTo(0);
            runFrames(2);
            expect(scrolled()).toBe(-40);
        });

        test('moves beyond the chart reach the drag through the document', () => {
            const { release, scrolled } = grabInBox();
            document.dispatchEvent(mouse('mousemove', { clientX: 700 }));
            runFrames(2);
            expect(scrolled()).toBe(40);
            release(700);
            runFrames(2);
            expect(scrolled()).toBe(40);
        });

        test('leaving the zone mid-drag stops the loop', () => {
            const { gantt, moveTo, scrolled } = grabInBox();
            moveTo(495);
            runFrames(2);
            const scrollAtLeaving = scrolled();
            moveTo(250);
            runFrames(3);
            expect(scrolled()).toBe(scrollAtLeaving);
            const redraws = vi.spyOn(gantt.chart.bars, 'setDragOffset');
            runFrames(3);
            expect(redraws).not.toHaveBeenCalled();
        });

        test('the loop stops at the end of the scroll range and a shallow step still scrolls 1 px', () => {
            const { gantt, moveTo, scrolled } = grabInBox({}, 25);
            moveTo(461);
            runFrames(1);
            expect(scrolled()).toBe(1);
            moveTo(495);
            runFrames(5);
            expect(scrolled()).toBe(25);
            const redraws = vi.spyOn(gantt.chart.bars, 'setDragOffset');
            runFrames(5);
            expect(redraws).not.toHaveBeenCalled();
        });

        test('no scrolling while the pointer is away from the sides', () => {
            const { scrolled } = grabInBox();
            runFrames(5);
            expect(scrolled()).toBe(0);
        });
    });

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
        const { gantt, motion, bar, day, press, moveTo, release } = mountChain({
            drag_snap: 'step',
            glide: false,
        });
        const setDragOffset = vi.spyOn(gantt.chart.bars, 'setDragOffset');
        const a = bar('A').getX();
        press(bar('A'), a);
        moveTo(a + day / 2 + 10);
        expect(bar('A').getX()).toBeCloseTo(a + day);
        release(a + day / 2 + 10);
        expect(setDragOffset).not.toHaveBeenCalled();
        expect(motion.running).toBe(false);
    });

    test('a move the Planner adjusts follows the pointer undamped', () => {
        const { wrapper, bar, day, press, moveTo } = mountChain({}, weekdays);
        const a = bar('A').getX();
        press(bar('A'), a);
        // Saturday: the preview draws A from Monday.
        moveTo(a + 5 * day);
        expect(wrapper.querySelector('.drag-limit')).toBe(null);
        expect(bar('A').getX()).toBeCloseTo(a + 5 * day);
    });

    test('a resize the Planner adjusts follows the pointer undamped', () => {
        const { bar, handle, xOf, press, moveTo } = mountChain({}, weekdays);
        press(handle('A', 'right'), bar('A').getX() + bar('A').getWidth());
        // Sunday: the preview ends A on Friday's end, before the weekend.
        const sunday = xOf(Temporal.Instant.from('2026-03-08T00:00Z'));
        moveTo(sunday);
        expect(bar('A').getX() + bar('A').getWidth()).toBeCloseTo(sunday);
    });

    test('a resize edge the Planner moves short of the pointer is not a stop', () => {
        const { gantt, bar, handle, day, press, moveTo } = mountChain();
        const preview = gantt.core.preview.bind(gantt.core);
        vi.spyOn(gantt.core, 'preview').mockImplementation((edit) =>
            preview({ ...edit, end: edit.end.subtract({ hours: 24 }) }),
        );
        const end = bar('A').getX() + bar('A').getWidth();
        press(handle('A', 'right'), end);
        moveTo(end + 2 * day);
        expect(bar('A').getX() + bar('A').getWidth()).toBeCloseTo(
            end + 2 * day,
        );
    });

    test('a resize at its minimum length rubber-bands', () => {
        const { bar, handle, day, press, moveTo } = mountChain();
        const end = bar('A').getX() + bar('A').getWidth();
        press(handle('A', 'left'), bar('A').getX());
        moveTo(end + 2 * day);
        const shown = bar('A').getX();
        expect(shown).toBeGreaterThan(end - day);
        expect(shown).toBeLessThan(end + day);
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

    describe('past a latest limit of a dependent', () => {
        const limited = {
            ...chain,
            entries: [
                chain.entries[0],
                { ...chain.entries[1], end: { latest: '2026-03-08' } },
            ],
        };
        // Each check uses up the frame's budget.
        const slowChecks = () => {
            let ms = 0;
            vi.spyOn(performance, 'now').mockImplementation(() => (ms += 100));
        };
        afterEach(() => vi.restoreAllMocks());

        test('a fast drag released there ends at the step before', () => {
            slowChecks();
            const { gantt, bar, day, press, moveTo, release } = mountChain(
                {},
                limited,
            );
            const a = bar('A').getX();
            press(bar('A'), a);
            moveTo(a + 4 * day);
            release(a + 4 * day);
            const { scheduled } = gantt.core.state.entry('A');
            expect(scheduled[0].start.toString()).toBe('2026-03-03T00:00:00Z');
        });

        test('the drag catches up frame by frame and shows the limit', () => {
            slowChecks();
            const { wrapper, bar, xOf, day, press, moveTo } = mountChain(
                { drag_snap: 'step' },
                limited,
            );
            const a = bar('A').getX();
            press(bar('A'), a);
            moveTo(a + 4 * day);
            expect(bar('A').getX()).toBeCloseTo(a + day);
            expect(wrapper.querySelector('.drag-limit')).toBe(null);

            runFrames();
            expect(bar('A').getX()).toBeCloseTo(a + day);
            const limit = wrapper.querySelector('.drag-limit');
            expect(parseFloat(limit.getAttribute('x1'))).toBeCloseTo(
                xOf(Temporal.Instant.from('2026-03-08T00:00Z')),
            );
            expect(
                wrapper.querySelector('.drag-limit-label').textContent,
            ).toMatch(/2026-03-08|Mar 8|8 Mar/);
        });
    });

    test('without drag_rubber the bar stops at the limit', () => {
        const { bar, day, press, moveTo } = mountChain({ drag_rubber: false });
        const limit = bar('B').getX();
        press(bar('B'), limit);
        moveTo(limit - 2 * day);
        expect(bar('B').getX()).toBeCloseTo(limit);
    });

    test('a rejected drag rubber-bands, then settles back', () => {
        const { gantt, motion, bar, day, press, moveTo, release } =
            mountChain();
        const rejected = {
            granted: false,
            rejection: { code: 'invalid-edit', message: 'no', ids: ['A'] },
        };
        vi.spyOn(gantt.core, 'preview').mockReturnValue(rejected);
        vi.spyOn(gantt.core, 'request').mockReturnValue(rejected);
        const a = bar('A').getX();
        press(bar('A'), a);
        moveTo(a + 2 * day);
        const shown = bar('A').getX();
        expect(shown).toBeGreaterThan(a);
        expect(shown - a).toBeLessThan(2 * day);

        release(a + 2 * day);
        expect(bar('A').getX()).toBeCloseTo(shown);
        runFrames();
        expect(bar('A').getX()).toBeCloseTo(a);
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

    test('a resize and a progress drag settle onto the result', () => {
        const chart = mountChain();
        const { gantt, motion, bar, handle, progress, xOf, day } = chart;
        const { press, moveTo, release } = chart;
        const end = bar('A').getX() + bar('A').getWidth();
        press(handle('A', 'right'), end);
        moveTo(end + day / 2 + 10);
        const shownWidth = bar('A').getWidth();
        release(end + day / 2 + 10);
        expect(bar('A').getWidth()).toBeCloseTo(shownWidth);
        runFrames();
        expect(bar('A').getWidth()).toBeCloseTo(end + day - bar('A').getX());
        expect(motion.running).toBe(false);

        const progressX = progress().getEndX();
        press(handle('A', 'progress'), progressX);
        moveTo(progressX + 10.3);
        const shownEnd = progress().getEndX();
        release(progressX + 10.3);
        expect(progress().getEndX()).toBeCloseTo(shownEnd);
        expect(motion.running).toBe(true);
        runFrames();
        expect(motion.running).toBe(false);
        const entry = gantt.core.state.entry('A');
        expect(progress().getEndX()).toBeCloseTo(
            xOf(progressEnd(entry.scheduled, entry.progress)),
        );
    });

    test('a release that re-renders the chart settles from where the bar was shown', () => {
        const spec = {
            timeZone: 'UTC',
            entries: [
                {
                    id: 'A',
                    name: 'A',
                    end: { latest: '2026-03-10' },
                    effort: '3d',
                },
            ],
        };
        const { gantt, motion, bar, press, moveTo, release } = mountChain(
            {},
            spec,
        );
        const a = bar('A').getX();
        press(bar('A'), a + 5);
        // Far left: the request extends the scroll range and renders anew.
        moveTo(300);
        const shownAt = gantt.chart.viewport.xToDate(bar('A').getX());
        const render = vi.spyOn(gantt, 'render');
        release(300);
        expect(render).toHaveBeenCalled();
        expect(motion.running).toBe(true);
        expect(bar('A').getX()).toBeCloseTo(
            gantt.chart.viewport.dateToX(shownAt),
            0,
        );
    });

    test('grabbing a gliding bar holds it where it is shown', () => {
        const { motion, bar, day, press, moveTo, release } = mountChain();
        const a = bar('A').getX();
        press(bar('A'), a);
        // Just past the half-way point, which the magnetic map keeps for any pull.
        moveTo(a + day / 2 + 1);
        release(a + day / 2 + 1);
        runFrames(2);
        expect(motion.running).toBe(true);
        const shown = bar('A').getX();
        expect(shown).not.toBeCloseTo(a + day);

        press(bar('A'), shown);
        runFrames();
        expect(bar('A').getX()).toBeCloseTo(shown);
        expect(motion.running).toBe(false);
        release(shown);
        runFrames();
        expect(bar('A').getX()).toBeCloseTo(a + day);
    });

    test("drag_snap 'step' never starts the animation loop", () => {
        const { bar, day, press, moveTo, release } = mountChain({
            drag_snap: 'step',
        });
        // Label layout asks for frames of its own.
        frames = [];
        const b = bar('B').getX();
        press(bar('A'), bar('A').getX());
        moveTo(bar('A').getX() + day);
        expect(bar('B').getX()).toBeCloseTo(b + day);
        release(bar('A').getX());
        expect(bar('B').getX()).toBeCloseTo(b + day);
        expect(frames).toEqual([]);
    });

    test('a progress drag over a gap follows the pointer', () => {
        const spec = {
            timeZone: 'UTC',
            timeSets: {
                weekdays: {
                    weekly: Object.fromEntries(
                        ['mon', 'tue', 'wed', 'thu', 'fri'].map((day) => [
                            day,
                            [['00:00', '24:00']],
                        ]),
                    ),
                },
            },
            availability: 'weekdays',
            entries: [
                {
                    id: 'P',
                    start: { earliest: '2026-03-05T01:00' },
                    effort: '3d',
                    progress: 50,
                },
            ],
        };
        const { handle, xOf, press, moveTo } = mountChain({}, spec);
        const progressX = () => +handle('P', 'progress').getAttribute('cx');
        press(handle('P', 'progress'), progressX());
        // Inside the weekend gap, which starts at 65.28 %.
        const pointer = xOf(Temporal.Instant.from('2026-03-08T12:00Z'));
        moveTo(pointer);
        expect(Math.abs(progressX() - pointer)).toBeLessThan(1);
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

    describe('progress handle', () => {
        const ends = {
            timeZone: 'UTC',
            entries: [0, 100].map((progress) => ({
                id: `P${progress}`,
                start: { earliest: '2026-03-02' },
                effort: '3d',
                progress,
            })),
        };

        test('at 0 % and 100 % it stays clear of the resize handles', () => {
            const { handle } = mountChain({}, ends);
            for (const id of ['P0', 'P100']) {
                const progress = box(handle(id, 'progress'));
                for (const side of ['left', 'right'])
                    expect(overlap(progress, box(handle(id, side)))).toBe(
                        false,
                    );
            }
        });

        test('a drag across its range gives 0 % and 100 %', () => {
            const { gantt, bar, handle, press, moveTo, release } = mountChain({
                drag_snap: 'step',
            });
            const x = bar('A').getX();
            const end = x + bar('A').getWidth();
            const progressOf = () => gantt.core.state.entry('A').progress;
            const dragTo = (to) => {
                const grab = +handle('A', 'progress').getAttribute('cx');
                press(handle('A', 'progress'), grab);
                moveTo(to);
                release(to);
            };
            dragTo(x + PROGRESS_HANDLE_INSET);
            expect(progressOf()).toBe(0);
            dragTo(end - PROGRESS_HANDLE_INSET);
            expect(progressOf()).toBe(100);
            dragTo(x);
            expect(progressOf()).toBe(0);
            dragTo(end);
            expect(progressOf()).toBe(100);
        });

        // Month view: about 4 px a day.
        const narrow = {
            timeZone: 'UTC',
            entries: [
                {
                    id: 'W5',
                    start: { earliest: '2026-03-02' },
                    effort: '5d',
                    progress: 0,
                },
                {
                    id: 'W3',
                    start: { earliest: '2026-03-02' },
                    effort: '3d',
                    progress: 50,
                },
            ],
        };

        test('on a narrow bar it stays clear of the resize handles', () => {
            const { handle } = mountChain({ view_mode: 'Month' }, narrow);
            const progress = handle('W5', 'progress');
            expect(progress.getAttribute('visibility')).not.toBe('hidden');
            for (const side of ['left', 'right'])
                expect(overlap(box(progress), box(handle('W5', side)))).toBe(
                    false,
                );
        });

        test('a bar too narrow for three handles hides it', () => {
            const { handle } = mountChain({ view_mode: 'Month' }, narrow);
            expect(handle('W3', 'progress').getAttribute('visibility')).toBe(
                'hidden',
            );
        });

        test('past the bar the handle stops at the end of its range', () => {
            const { handle, bar, press, moveTo } = mountChain();
            const progress = handle('A', 'progress');
            const end = right(bar('A'));
            press(progress, +progress.getAttribute('cx'));
            for (const overshoot of [10, 80]) {
                moveTo(end + overshoot);
                expect(+progress.getAttribute('cx')).toBeCloseTo(
                    end - PROGRESS_HANDLE_INSET,
                );
            }
        });
    });

    describe('gap handles', () => {
        // A ends 03-05; B starts 1d after it, on 03-06.
        const gapped = {
            timeZone: 'UTC',
            entries: [
                chain.entries[0],
                {
                    id: 'B',
                    name: 'B',
                    start: { earliest: '1d after A.end' },
                    end: { latest: '2026-03-20' },
                    effort: '2d',
                },
                {
                    id: 'M',
                    name: 'M',
                    kind: 'milestone',
                    start: { earliest: '1d after A.end' },
                },
                { id: 'L', start: { earliest: '2026-03-12' }, effort: '1d' },
                {
                    id: 'E',
                    name: 'E',
                    end: { latest: '1d before L.start' },
                    effort: '2d',
                },
                // Scheduled forward to 03-03; the deadline gap ends at 03-04.
                {
                    id: 'F',
                    name: 'F',
                    start: { earliest: '2026-03-02' },
                    end: { latest: '1d before L.start' },
                    effort: '1d',
                },
                // The fixed 03-10 sets the start, not the gap after A.
                {
                    id: 'S',
                    name: 'S',
                    start: { earliest: ['1d after A.end', '2026-03-10'] },
                    effort: '1d',
                },
                {
                    id: 'N',
                    name: 'N',
                    kind: 'milestone',
                    end: { latest: '1d before L.start' },
                },
            ],
        };
        const instant = (iso) => Temporal.Instant.from(`${iso}T00:00Z`);
        const days = (n) => Temporal.Duration.from({ days: n });

        function mountGaps(options = { drag_snap: 'step', glide: false }) {
            const chart = mountChain(options, gapped);
            const { gantt, wrapper } = chart;
            const requests = vi.spyOn(gantt.core, 'request');
            const gapHandle = (id) =>
                wrapper.querySelector(
                    `.bar-wrapper[data-id="${id}"] .handle.gap`,
                );
            const gapBar = (id) =>
                wrapper.querySelector(`.bar-wrapper[data-id="${id}"] .gap-bar`);
            const startOf = (id) =>
                gantt.core.state.entry(id).scheduled[0].start;
            const endOf = (id) =>
                gantt.core.state.entry(id).scheduled.at(-1).end;
            return { ...chart, requests, gapHandle, gapBar, startOf, endOf };
        }

        test('each gap bar has a handle naming its anchor', () => {
            const { gapHandle } = mountGaps();
            const attributes = (id) =>
                ['data-side', 'data-list', 'data-ref'].map((name) =>
                    gapHandle(id).getAttribute(name),
                );
            expect(attributes('B')).toEqual(['start', 'earliest', 'A.end']);
            expect(attributes('E')).toEqual(['end', 'latest', 'L.start']);
            expect(gapHandle('A')).toBe(null);
        });

        test("a milestone's gap bars and handles stay off its diamond", () => {
            const { bar, gapHandle, gapBar } = mountGaps();
            for (const id of ['M', 'N']) {
                const diamond = bar(id);
                const center = middle(diamond);
                const tip = (+diamond.getAttribute('width') * Math.SQRT2) / 2;
                const [left, rightTip] = [center - tip, center + tip];
                const outside = (x1, x2) =>
                    x2 <= left + 1e-6 || x1 >= rightTip - 1e-6;
                const gap = gapBar(id);
                expect(outside(+gap.getAttribute('x'), right(gap))).toBe(true);
                const handle = gapHandle(id);
                expect(outside(+handle.getAttribute('x'), right(handle))).toBe(
                    true,
                );
            }
        });

        test('the gap handle sits at the middle of its gap bar, also while dragging', () => {
            const chart = mountGaps();
            const { bar, gapHandle, gapBar, day } = chart;
            expect(middle(gapHandle('B'))).toBeCloseTo(middle(gapBar('B')));
            const b = bar('B').getX();
            chart.press(gapHandle('B'), b);
            chart.moveTo(b + 2 * day);
            expect(middle(gapHandle('B'))).toBeCloseTo(middle(gapBar('B')));
            expect(+gapBar('B').getAttribute('width')).toBeCloseTo(3 * day);
        });

        test('resize handles stay centred on the edges after an update', () => {
            const chart = mountGaps();
            const { bar, handle, day } = chart;
            const end = right(bar('A'));
            chart.press(handle('A', 'right'), end);
            chart.moveTo(end + day);
            expect(middle(handle('A', 'right'))).toBeCloseTo(right(bar('A')));
            expect(middle(handle('A', 'left'))).toBeCloseTo(bar('A').getX());
        });

        test('a gap dragged to zero keeps its handle, which grows it again', () => {
            const chart = mountGaps();
            const { wrapper, bar, gapHandle, gapBar, day, requests } = chart;
            const b = bar('B').getX();
            chart.press(gapHandle('B'), b);
            chart.moveTo(b - 2 * day);
            chart.release(b - 2 * day);
            expect(requests.mock.calls[0][0].gap.sign).toBe(0);
            expect(gapBar('B')).toBe(null);
            const zeroGap = gapHandle('B');
            const x = middle(zeroGap);
            expect(x).toBeCloseTo(bar('B').getX() - ZERO_GAP_HANDLE_DISTANCE);

            requests.mockClear();
            chart.press(zeroGap, x);
            chart.moveTo(x + 2 * day);
            chart.release(x + 2 * day);
            expect(requests).toHaveBeenCalledTimes(1);
            expect(requests.mock.calls[0][0].gap).toEqual(days(2));
            expect(
                wrapper.querySelector('.bar-wrapper[data-id="B"] .gap-bar'),
            ).not.toBe(null);
        });

        test('in a narrow column the gap handle stays off the bar and its resize handle', () => {
            const { bar, handle, gapHandle } = mountGaps({
                view_mode: 'Month',
                drag_snap: 'step',
            });
            const gap = box(gapHandle('B'));
            expect(overlap(gap, box(bar('B')))).toBe(false);
            expect(overlap(gap, box(handle('B', 'left')))).toBe(false);
            const diamond = bar('M');
            const center = middle(diamond);
            const tip = (+diamond.getAttribute('width') * Math.SQRT2) / 2;
            expect(
                overlap(box(gapHandle('M')), [center - tip, center + tip]),
            ).toBe(false);
        });

        test('resize and gap handles are as tall as the bar, the diamond for a milestone', () => {
            const { bar, handle, gapHandle } = mountGaps();
            const span = (element) => {
                const y = +element.getAttribute('y');
                return [y, y + +element.getAttribute('height')];
            };
            for (const element of [handle('B', 'left'), handle('B', 'right')])
                expect(span(element)).toEqual(span(bar('B')));
            expect(span(gapHandle('B'))).toEqual(span(bar('B')));
            const diamond = bar('M');
            const [top, bottom] = span(diamond);
            const middleY = (top + bottom) / 2;
            const half = ((bottom - top) * Math.SQRT2) / 2;
            const [y1, y2] = span(gapHandle('M'));
            expect(y1).toBeCloseTo(middleY - half);
            expect(y2).toBeCloseTo(middleY + half);
        });

        test('gap handles look like resize handles and lie above the arrows and gap bars', () => {
            const chart = mountGaps();
            const { gantt, bar, handle, gapHandle, gapBar, day } = chart;
            const b = bar('B').getX();
            chart.press(gapHandle('B'), b);
            chart.moveTo(b - 2 * day);
            chart.release(b - 2 * day);
            const resize = handle('A', 'right');
            const fromBarTop = (element, id) =>
                +element.getAttribute('y') - bar(id).getY();
            for (const [gap, id] of [
                [gapHandle('B'), 'B'],
                [gapHandle('F'), 'F'],
            ]) {
                expect(gap.tagName).toBe('rect');
                expect(gap.classList.contains('handle')).toBe(true);
                for (const name of ['width', 'height', 'rx'])
                    expect(gap.getAttribute(name)).toBe(
                        resize.getAttribute(name),
                    );
                expect(fromBarTop(gap, id)).toBeCloseTo(
                    fromBarTop(resize, 'A'),
                );
            }
            const { layers } = gantt.chart;
            const follows = (a, b) =>
                Boolean(
                    b.compareDocumentPosition(a) &
                    Node.DOCUMENT_POSITION_FOLLOWING,
                );
            expect(follows(gapHandle('F'), layers.arrow)).toBe(true);
            expect(follows(gapHandle('F'), gapBar('F'))).toBe(true);
        });

        test('no gap handles on a read-only chart', () => {
            const { gapHandle } = mountGaps({ readonly_dates: true });
            expect(gapHandle('B')).toBe(null);
        });

        test('dragging the handle 2 columns away moves the bar and sends one gap request', () => {
            const chart = mountGaps();
            const { bar, gapHandle, gapBar, xOf, day, requests } = chart;
            const b = bar('B').getX();
            chart.press(gapHandle('B'), b);
            chart.moveTo(b + 2 * day);
            expect(bar('B').getX()).toBeCloseTo(b + 2 * day);
            // The gap's outer end stays at A's end.
            expect(gapBar('B').getX()).toBeCloseTo(xOf(instant('2026-03-05')));
            chart.release(b + 2 * day);
            expect(requests).toHaveBeenCalledTimes(1);
            expect(requests.mock.calls[0][0]).toEqual({
                type: 'gap',
                id: 'B',
                edge: 'start',
                list: 'earliest',
                ref: { id: 'A', edge: 'end' },
                gap: days(3),
            });
            expect(chart.startOf('B')).toEqual(instant('2026-03-08'));
        });

        test('slack lines hide while a drag previews them and return after', () => {
            const chart = mountGaps();
            const { wrapper, bar, gapHandle, day } = chart;
            const slackOf = (id) =>
                wrapper.querySelectorAll(
                    `.bar-wrapper[data-id="${id}"] .slack`,
                );
            expect(slackOf('B').length).toBeGreaterThan(0);
            const b = bar('B').getX();
            chart.press(gapHandle('B'), b);
            chart.moveTo(b + 2 * day);
            expect(slackOf('B').length).toBe(0);
            chart.release(b + 2 * day);
            expect(slackOf('B').length).toBeGreaterThan(0);
        });

        test('toward the anchor the drag stops at gap zero with the cause line', () => {
            const chart = mountGaps();
            const { wrapper, bar, gapHandle, xOf, day, requests } = chart;
            const b = bar('B').getX();
            chart.press(gapHandle('B'), b);
            chart.moveTo(b - 3 * day);
            const anchorX = xOf(instant('2026-03-05'));
            expect(bar('B').getX()).toBeCloseTo(anchorX);
            const limit = wrapper.querySelector('.drag-limit');
            expect(+limit.getAttribute('x1')).toBeCloseTo(anchorX);

            chart.release(b - 3 * day);
            expect(requests).toHaveBeenCalledTimes(1);
            expect(requests.mock.calls[0][0].gap.sign).toBe(0);
            expect(chart.startOf('B')).toEqual(instant('2026-03-05'));
        });

        test('a milestone gap handle drags the milestone', () => {
            const chart = mountGaps();
            const { gapHandle, xOf, day, requests } = chart;
            const m = xOf(chart.startOf('M'));
            chart.press(gapHandle('M'), m);
            chart.moveTo(m + day);
            chart.release(m + day);
            expect(requests.mock.calls[0][0]).toMatchObject({
                id: 'M',
                gap: days(2),
            });
            expect(chart.startOf('M')).toEqual(instant('2026-03-07'));
        });

        test('an entry scheduled from its end drags its end gap', () => {
            const chart = mountGaps();
            const { gapHandle, xOf, day, requests } = chart;
            // E ends 1d before L starts on 03-12.
            const e = xOf(chart.endOf('E'));
            expect(chart.endOf('E')).toEqual(instant('2026-03-11'));
            chart.press(gapHandle('E'), e);
            chart.moveTo(e - 2 * day);
            chart.release(e - 2 * day);
            expect(requests.mock.calls[0][0]).toMatchObject({
                id: 'E',
                edge: 'end',
                list: 'latest',
                ref: { id: 'L', edge: 'start' },
                gap: days(3),
            });
            expect(chart.endOf('E')).toEqual(instant('2026-03-09'));

            requests.mockClear();
            const moved = xOf(chart.endOf('E'));
            chart.press(gapHandle('E'), moved);
            chart.moveTo(moved + 5 * day);
            chart.release(moved + 5 * day);
            expect(requests.mock.calls[0][0].gap.sign).toBe(0);
            expect(chart.endOf('E')).toEqual(instant('2026-03-12'));
        });

        test('a magnetic gap drag shows the bar between snap points with the handle', () => {
            const chart = mountGaps({});
            const { bar, gapHandle, day } = chart;
            const b = bar('B').getX();
            chart.press(gapHandle('B'), b);
            chart.moveTo(b + 2 * day + day / 2 - 5);
            runFrames();
            expect(bar('B').getX()).toBeGreaterThan(b + 2 * day + 1);
            expect(bar('B').getX()).toBeLessThan(b + 2 * day + day / 2);
        });

        describe('while the gap does not move the edge, the bar stays and the gap bar grows the way the pointer goes', () => {
            const width = (element) => +element.getAttribute('width');

            test('a deadline gap of an entry scheduled forward', () => {
                const chart = mountGaps({});
                const { bar, gapHandle, gapBar, xOf, day, requests } = chart;
                const x = bar('F').getX();
                const end = xOf(chart.endOf('F'));
                chart.press(gapHandle('F'), end);
                chart.moveTo(end + 2 * day);
                runFrames();
                expect(bar('F').getX()).toBeCloseTo(x);
                expect(width(gapBar('F'))).toBeCloseTo(3 * day);

                chart.release(end + 2 * day);
                runFrames();
                expect(requests.mock.calls[0][0].gap).toEqual(days(3));
                expect(bar('F').getX()).toBeCloseTo(x);
            });

            test('an after gap while another limit sets the start', () => {
                const chart = mountGaps({});
                const { bar, gapHandle, gapBar, day } = chart;
                const s = bar('S').getX();
                chart.press(gapHandle('S'), s);
                chart.moveTo(s - 2 * day);
                runFrames();
                expect(bar('S').getX()).toBeCloseTo(s);
                expect(width(gapBar('S'))).toBeCloseTo(3 * day);
            });
        });

        test('a press on the gap bar body is inert', () => {
            const chart = mountGaps();
            const { gantt, bar, gapBar, day, requests } = chart;
            const clicks = [];
            gantt.on('click', (payload) => clicks.push(payload));
            const b = bar('B').getX();
            chart.press(gapBar('B'), b - day / 2);
            chart.moveTo(b + day);
            chart.release(b + day);
            gapBar('B').dispatchEvent(mouse('click'));
            expect(requests).not.toHaveBeenCalled();
            expect(bar('B').getX()).toBeCloseTo(b);
            expect(clicks).toEqual([]);
        });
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
