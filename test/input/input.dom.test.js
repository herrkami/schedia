// @vitest-environment happy-dom
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, describe, expect, test, vi } from 'vitest';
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
