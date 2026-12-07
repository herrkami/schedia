// @vitest-environment happy-dom
import { describe, expect, test, vi } from 'vitest';
import { NOW, mountGantt } from './dom.js';
import { Temporal } from '../../src/time/temporal_utils.js';

const stateSpec = {
    timeZone: 'UTC',
    entries: [
        {
            id: 'T',
            name: 'Task',
            start: { earliest: '2026-03-02' },
            effort: '3d',
        },
        {
            id: 'M',
            name: 'Milestone',
            kind: 'milestone',
            end: { latest: '2026-03-10' },
        },
        {
            id: 'G',
            name: 'Group',
            kind: 'group',
            start: { earliest: 'T.start' },
            end: { latest: 'T.end' },
        },
    ],
};

const mouse = (type, clientX) =>
    new MouseEvent(type, { clientX, clientY: 0, bubbles: true });

describe('chart in a DOM', () => {
    test('draws one bar wrapper per entry, by kind', () => {
        const { wrapper } = mountGantt(stateSpec);
        const bar = (id) =>
            wrapper.querySelector(`.bar-wrapper[data-id="${id}"] .bar`);

        expect(wrapper.querySelectorAll('.bar-wrapper[data-id]')).toHaveLength(
            3,
        );
        expect(bar('M').classList.contains('milestone')).toBe(true);
        expect(bar('G').classList.contains('group-bar')).toBe(true);
    });

    test('opens the popup on a click but not after a drag', () => {
        const { wrapper } = mountGantt(stateSpec);
        const task = wrapper.querySelector('.bar-wrapper[data-id="T"]');
        const popup = wrapper.querySelector('.popup-wrapper');

        task.dispatchEvent(mouse('mousedown', 100));
        task.dispatchEvent(mouse('mouseup', 100));
        expect(popup.classList.contains('hide')).toBe(false);

        popup.classList.add('hide');
        task.dispatchEvent(mouse('mousedown', 100));
        task.dispatchEvent(mouse('mousemove', 140));
        task.dispatchEvent(mouse('mouseup', 140));
        expect(popup.classList.contains('hide')).toBe(true);
    });
});

describe('option now', () => {
    const task = {
        timeZone: 'UTC',
        entries: [{ id: 'T', start: { earliest: '2026-03-02' }, effort: '2d' }],
    };
    const startOf = (gantt) =>
        gantt.core.state.entry('T').scheduled[0].start.toString();

    test('a time string in the State time zone sets now and moves nothing', () => {
        const { gantt } = mountGantt(task, { now: '2026-03-10' });
        expect(gantt.core.now().toString()).toBe('2026-03-10T00:00:00Z');
        expect(startOf(gantt)).toBe('2026-03-02T00:00:00Z');
    });

    // Without entries, nothing depends on the clock that these fall back to.
    const empty = { timeZone: 'UTC', entries: [] };

    test('an invalid value is a problem and the clock, not an exception', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { gantt } = mountGantt(empty, { now: 'soon' });
        expect(warn).toHaveBeenCalledWith(
            'now: invalid value soon',
            expect.objectContaining({ code: 'invalid-option' }),
        );
        expect(gantt.core.state.now).toBe(null);
        warn.mockRestore();
    });

    test('null is the clock, without a problem', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { gantt } = mountGantt(empty, { now: null });
        expect(warn).not.toHaveBeenCalled();
        expect(gantt.core.state.now).toBe(null);
        warn.mockRestore();
    });

    test('updateOptions applies now and reports the change', () => {
        const { gantt } = mountGantt(task);
        const changes = [];
        gantt.on('change', (change) => changes.push(change));
        gantt.updateOptions({ now: '2026-03-10' });
        expect(startOf(gantt)).toBe('2026-03-02T00:00:00Z');
        expect(changes).toHaveLength(1);
        expect([...changes[0].changed]).toEqual([]);
        expect(changes[0].problems.map(({ code }) => code)).toEqual([
            'overdue-effort',
        ]);
    });

    test('an undefined now in updateOptions keeps now', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { gantt } = mountGantt(task);
        const changes = [];
        gantt.on('change', (change) => changes.push(change));
        gantt.updateOptions({ now: undefined });
        expect(warn).not.toHaveBeenCalled();
        expect(changes.flatMap((change) => change.problems)).toEqual([]);
        expect(gantt.core.state.now.toString()).toBe(NOW);
        warn.mockRestore();
    });

    test('an invalid now in updateOptions returns to the clock', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { gantt } = mountGantt(empty);
        const changes = [];
        gantt.on('change', (change) => changes.push(change));
        gantt.updateOptions({ now: 'soon' });
        expect(gantt.core.state.now).toBe(null);
        expect(changes[0].problems).toEqual([
            {
                code: 'invalid-option',
                message: 'now: invalid value soon',
                ids: [],
            },
        ]);
        warn.mockRestore();
    });
});

describe('option move_writes', () => {
    const gapped = {
        timeZone: 'UTC',
        entries: [
            { id: 'A', start: { earliest: '2026-03-02' }, effort: '3d' },
            { id: 'B', start: { earliest: '1d after A.end' }, effort: '1d' },
        ],
    };
    const moveB = (gantt) =>
        gantt.core.request({
            type: 'move',
            id: 'B',
            from: Temporal.Instant.from('2026-03-08T00:00Z'),
        });
    const startOfB = (gantt) =>
        gantt.getState().entries.find(({ id }) => id === 'B').start;

    test("'gap' lets a move rewrite the gap", () => {
        const { gantt } = mountGantt(gapped, { move_writes: 'gap' });
        expect(moveB(gantt).granted).toBe(true);
        expect(startOfB(gantt)).toEqual({ earliest: '3d after A.end' });
    });

    test("updateOptions back to 'placement' writes the placement", () => {
        const { gantt } = mountGantt(gapped, { move_writes: 'gap' });
        gantt.updateOptions({ move_writes: 'placement' });
        moveB(gantt);
        expect(startOfB(gantt)).toEqual({ earliest: '1d after A.end' });
    });
});

describe('now line and labelled marks', () => {
    const marks = {
        timeZone: 'UTC',
        entries: [
            {
                id: 'L',
                name: 'Late',
                start: { earliest: '2026-03-02' },
                effort: '5d',
                end: { latest: '2026-03-04' },
            },
            {
                id: 'S',
                name: 'Slack',
                start: { earliest: '2026-03-02' },
                effort: '2d',
                end: { latest: '2026-03-10' },
            },
        ],
    };

    test('the now line sits at now and is labelled', () => {
        const { gantt, wrapper } = mountGantt(marks, { now: '2026-03-03' });
        const line = wrapper.querySelector('.current-highlight');
        const left = gantt.chart.viewport.dateToX(
            Temporal.Instant.from('2026-03-03T00:00:00Z'),
        );
        expect(parseFloat(line.style.left)).toBeCloseTo(left);
        expect(line.querySelector('.now-label').textContent).toBe('now');
    });

    test('a late entry shows its lateness and what sets its latest end', () => {
        const { wrapper } = mountGantt(marks, { now: '2026-03-02' });
        const bar = wrapper.querySelector('.bar-wrapper[data-id="L"]');
        expect(bar.querySelector('.late-label').textContent).toMatch(/ late$/);
        expect(bar.querySelector('.late-limit-label').textContent).toMatch(
            /^by /,
        );
    });

    test('an entry missing a dropped anchor is late by that limit', () => {
        const conflict = {
            timeZone: 'UTC',
            entries: [
                {
                    id: 'A',
                    name: 'Draft',
                    start: { earliest: '2026-03-02' },
                    effort: '2d',
                },
                {
                    id: 'D',
                    name: 'Translate',
                    start: { earliest: 'A.end' },
                    end: { latest: '2d after A.end' },
                    effort: '3d',
                },
            ],
        };
        const { wrapper } = mountGantt(conflict, { now: '2026-03-02' });
        const bar = wrapper.querySelector('.bar-wrapper[data-id="D"]');
        expect(bar.querySelector('.late-label').textContent).toMatch(/ late$/);
        expect(bar.querySelector('.late-limit-label').textContent).toBe(
            'by 2d after end of Draft',
        );
    });

    test('a late Translate draws no slack after and is critical', () => {
        const translate = {
            timeZone: 'UTC',
            entries: [
                {
                    id: 'A',
                    name: 'Draft',
                    start: { earliest: '2026-03-02' },
                    effort: '2d',
                },
                {
                    id: 'D',
                    name: 'Translate',
                    start: { earliest: 'A.end' },
                    end: { latest: '2d after A.end' },
                    effort: '4d',
                },
            ],
        };
        const { gantt, wrapper } = mountGantt(translate, {
            now: '2026-03-02',
        });
        expect(gantt.core.state.entry('D').scheduled.length).toBeGreaterThan(0);
        const bar = wrapper.querySelector('.bar-wrapper[data-id="D"]');
        expect(bar.querySelector('.slack.after')).toBe(null);
        expect(bar.classList.contains('critical')).toBe(true);
    });

    test('a late mark appears and clears when only the anchor target moves', () => {
        const spec = {
            timeZone: 'UTC',
            entries: [
                {
                    id: 'y',
                    name: 'Review',
                    start: { earliest: '2026-12-10' },
                    effort: '1d',
                },
                {
                    id: 'x',
                    name: 'Draft',
                    start: { earliest: '2026-12-05' },
                    end: { latest: '1d before y.start' },
                    effort: '2d',
                },
            ],
        };
        const { gantt, wrapper } = mountGantt(spec);
        const lateOfX = () =>
            wrapper.querySelector('.bar-wrapper[data-id="x"] .late');
        expect(lateOfX()).toBe(null);
        const startY = (earliest) =>
            gantt.request({
                type: 'update',
                id: 'y',
                entry: { start: { earliest } },
            });
        startY('2026-12-07');
        expect(lateOfX().querySelector('.late-label').textContent).toBe(
            '1d late',
        );
        startY('2026-12-10');
        expect(lateOfX()).toBe(null);
    });

    test('an entry with slack on both sides draws a slack line on each', () => {
        const both = {
            timeZone: 'UTC',
            entries: [
                {
                    id: 'B',
                    start: { earliest: '2026-03-02' },
                    placement: '+2d',
                    effort: '2d',
                    end: { latest: '2026-03-07' },
                },
            ],
        };
        const { gantt, wrapper } = mountGantt(both, { now: '2026-03-02' });
        const bar = wrapper.querySelector('.bar-wrapper[data-id="B"]');
        const label = (side) =>
            bar.querySelector(`.slack.${side} .slack-label`).textContent;
        expect(label('before')).toBe('2d');
        expect(label('after')).toBe('1d');
        const dateToX = (instant) => gantt.chart.viewport.dateToX(instant);
        const tick = (side) =>
            parseFloat(
                bar
                    .querySelector(`.slack.${side} .slack-tick`)
                    .getAttribute('x1'),
            );
        expect(tick('before')).toBeCloseTo(
            dateToX(Temporal.Instant.from('2026-03-02T00:00Z')),
        );
        expect(tick('after')).toBeCloseTo(
            dateToX(Temporal.Instant.from('2026-03-07T00:00Z')),
        );
        expect(bar.querySelector('.slack.after title').textContent).toBe(
            'B has 2d slack before and 1d slack after.',
        );
    });

    test('a slack line starts beyond the gap bar', () => {
        const gapped = {
            timeZone: 'UTC',
            entries: [
                { id: 'A', start: { earliest: '2026-03-02' }, effort: '1d' },
                {
                    id: 'B',
                    start: { earliest: '1d after A.end' },
                    placement: '+1d',
                    effort: '1d',
                },
            ],
        };
        const { wrapper } = mountGantt(gapped, { now: '2026-03-02' });
        const bar = wrapper.querySelector('.bar-wrapper[data-id="B"]');
        const gap = bar.querySelector('.gap-bar');
        const before = bar.querySelector('.slack.before .slack-line');
        expect(parseFloat(before.getAttribute('x2'))).toBeCloseTo(
            parseFloat(gap.getAttribute('x')),
        );
    });

    test('leaves labels out where they do not fit', () => {
        const narrow = {
            timeZone: 'UTC',
            entries: [
                {
                    id: 'L',
                    start: { earliest: '2026-03-02' },
                    effort: '1d',
                    end: { latest: '2026-03-02T20:00' },
                },
                {
                    id: 'S',
                    start: { earliest: '2026-03-02' },
                    effort: '2d',
                    end: { latest: '2026-03-04T02:00' },
                },
            ],
        };
        const { wrapper } = mountGantt(narrow, { now: '2026-03-02' });
        const late = wrapper.querySelector('.bar-wrapper[data-id="L"]');
        const slack = wrapper.querySelector('.bar-wrapper[data-id="S"]');
        expect(late.querySelector('.late-shade')).not.toBe(null);
        expect(late.querySelector('.late-label').getAttribute('display')).toBe(
            'none',
        );
        expect(slack.querySelector('.slack-line')).not.toBe(null);
        expect(slack.querySelector('.slack-label')).toBe(null);
    });
});

describe('dragging previews', () => {
    const chain = {
        timeZone: 'UTC',
        entries: [
            {
                id: 'A',
                name: 'Draft',
                start: { earliest: '2026-03-02' },
                effort: '2d',
            },
            { id: 'B', start: { earliest: 'A.end' }, effort: '2d' },
        ],
    };
    const at = (iso) => Temporal.Instant.from(`${iso}Z`);
    // happy-dom takes offsetX from the init; drags read it.
    const pointer = (type, offsetX) =>
        new MouseEvent(type, { offsetX, clientX: offsetX, bubbles: true });

    function mountChain(spec = chain, options) {
        const { gantt, wrapper } = mountGantt(spec, options);
        const events = [];
        gantt.on('change', (change) => events.push(change));
        gantt.on('reject', (reject) => events.push(reject));
        const xOf = (iso) => gantt.chart.viewport.dateToX(at(iso));
        const barOf = (id) =>
            wrapper.querySelector(`.bar-wrapper[data-id="${id}"] .bar`);
        const startOf = (id) =>
            gantt.core.state.entry(id).scheduled[0].start.toString();
        const drag = (element, fromX, ...toXs) => {
            element.dispatchEvent(pointer('mousedown', fromX));
            for (const x of toXs)
                gantt.chart.$svg.dispatchEvent(pointer('mousemove', x));
            return () =>
                gantt.chart.$svg.dispatchEvent(pointer('mouseup', toXs.at(-1)));
        };
        return { gantt, wrapper, events, xOf, barOf, startOf, drag };
    }

    test('a bar dragged past its limit stops there with the limit labelled', () => {
        // The magnetic drag's rubber band is in the input tests.
        const { wrapper, events, xOf, barOf, startOf, drag } = mountChain(
            chain,
            { drag_snap: 'step' },
        );
        const grab = xOf('2026-03-04T12:00');
        const release = drag(
            barOf('B'),
            grab,
            grab + xOf('2026-03-02T00:00') - xOf('2026-03-04T00:00'),
        );

        expect(barOf('B').getX()).toBeCloseTo(xOf('2026-03-04T00:00'));
        expect(wrapper.querySelector('.drag-limit-label').textContent).toBe(
            'end of Draft',
        );
        expect(
            parseFloat(wrapper.querySelector('.drag-limit').getAttribute('x1')),
        ).toBeCloseTo(xOf('2026-03-04T00:00'));
        release();

        expect(startOf('B')).toBe('2026-03-04T00:00:00Z');
        expect(barOf('B').getX()).toBeCloseTo(xOf('2026-03-04T00:00'));
        expect(wrapper.querySelector('.drag-limit')).toBe(null);
        expect(events).toEqual([]);
    });

    test("a dependent's gap bar moves with its bar in a preview", () => {
        const gapped = {
            ...chain,
            entries: [
                chain.entries[0],
                {
                    id: 'B',
                    start: { earliest: '1d after A.end' },
                    effort: '2d',
                },
            ],
        };
        const { wrapper, xOf, barOf, drag } = mountChain(gapped, {
            drag_snap: 'step',
        });
        const gapOf = () =>
            wrapper.querySelector('.bar-wrapper[data-id="B"] .gap-bar');
        expect(gapOf().getEndX()).toBeCloseTo(barOf('B').getX());
        const grab = xOf('2026-03-03T00:00');
        drag(
            barOf('A'),
            grab,
            grab + xOf('2026-03-05T00:00') - xOf('2026-03-04T00:00'),
        );

        expect(barOf('B').getX()).toBeCloseTo(xOf('2026-03-06T00:00'));
        const group = gapOf().parentNode;
        const shift = Number(
            /translate\((\S+)/.exec(group.getAttribute('transform'))[1],
        );
        expect(gapOf().getEndX() + shift).toBeCloseTo(barOf('B').getX());
    });

    test('a late mark in a preview measures against the previewed anchor target', () => {
        const conflict = {
            timeZone: 'UTC',
            entries: [
                {
                    id: 'A',
                    name: 'Draft',
                    start: { earliest: '2026-03-02' },
                    effort: '2d',
                },
                {
                    id: 'D',
                    name: 'Translate',
                    start: { earliest: 'A.end' },
                    end: { latest: '2d after A.end' },
                    effort: '4d',
                },
            ],
        };
        const { wrapper, xOf, barOf, drag } = mountChain(conflict);
        const lateOfD = () =>
            wrapper.querySelector('.bar-wrapper[data-id="D"] .late');
        expect(lateOfD().querySelector('.late-label').textContent).toBe(
            '2d late',
        );
        const grab = xOf('2026-03-03T00:00');
        const release = drag(barOf('A'), grab, xOf('2026-03-05T00:00'));

        expect(lateOfD().querySelector('.late-label').textContent).toBe(
            '2d late',
        );
        expect(
            parseFloat(
                lateOfD().querySelector('.late-limit').getAttribute('x1'),
            ),
        ).toBeCloseTo(xOf('2026-03-08T00:00'));
        release();
    });

    test('a bar dragged before now does not stop there', () => {
        const withPlacement = {
            ...chain,
            entries: [
                chain.entries[0],
                { ...chain.entries[1], placement: '+2d' },
            ],
        };
        const { wrapper, xOf, barOf, drag } = mountChain(withPlacement, {
            now: '2026-03-08',
        });
        const grab = xOf('2026-03-06T12:00');
        const release = drag(barOf('B'), grab, xOf('2026-03-05T12:00'));

        expect(barOf('B').getX()).toBeCloseTo(xOf('2026-03-05T00:00'));
        expect(wrapper.querySelector('.drag-limit')).toBe(null);
        release();
    });

    test('the drag limit links to the edge it refers to and marks that bar', () => {
        const { wrapper, xOf, barOf, drag } = mountChain();
        const grab = xOf('2026-03-04T12:00');
        const release = drag(barOf('B'), grab, xOf('2026-03-01T00:00'));

        const link = wrapper.querySelector('.cause-link');
        expect(parseFloat(link.getAttribute('x2'))).toBeCloseTo(
            xOf('2026-03-04T00:00'),
        );
        expect(
            wrapper
                .querySelector('.bar-wrapper[data-id="A"]')
                .classList.contains('cause'),
        ).toBe(true);
        release();

        expect(wrapper.querySelector('.cause-link')).toBe(null);
        expect(wrapper.querySelector('.bar-wrapper.cause')).toBe(null);
    });

    test('hovering a late mark links to the dependent that sets it', () => {
        const spec = {
            timeZone: 'UTC',
            entries: [
                {
                    id: 'A',
                    name: 'Draft',
                    start: { earliest: '2026-03-02' },
                    effort: '2d',
                },
                {
                    id: 'B',
                    name: 'Review',
                    start: { earliest: 'A.end' },
                    effort: '2d',
                    end: { latest: '2026-03-05' },
                },
            ],
        };
        const { wrapper, xOf } = mountChain(spec);
        const late = wrapper.querySelector('.bar-wrapper[data-id="A"] .late');
        expect(
            wrapper.querySelector('.bar-wrapper[data-id="A"] .late-limit-label')
                .textContent,
        ).toBe('for Review');

        late.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        const link = wrapper.querySelector('.cause-link');
        expect(parseFloat(link.getAttribute('x1'))).toBeCloseTo(
            xOf('2026-03-03T00:00'),
        );
        expect(parseFloat(link.getAttribute('x2'))).toBeCloseTo(
            xOf('2026-03-04T00:00'),
        );
        expect(
            wrapper
                .querySelector('.bar-wrapper[data-id="B"]')
                .classList.contains('cause'),
        ).toBe(true);

        late.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
        expect(wrapper.querySelector('.cause-link')).toBe(null);
    });

    test('a started task resized at its start grows by the travel', () => {
        // Done 03-01..03-03, remaining 03-03..03-05.
        const started = {
            timeZone: 'UTC',
            entries: [
                {
                    id: 'T',
                    start: { earliest: '2026-02-26' },
                    placement: '+3d',
                    effort: '4d',
                    progress: 50,
                },
            ],
        };
        const { wrapper, gantt, xOf, barOf, drag } = mountChain(started, {
            now: '2026-03-11',
        });
        const handle = wrapper.querySelector(
            '.bar-wrapper[data-id="T"] .handle.left',
        );
        const release = drag(
            handle,
            xOf('2026-03-01T00:00'),
            xOf('2026-02-28T00:00'),
        );

        expect(barOf('T').getX()).toBeCloseTo(xOf('2026-02-28T00:00'));
        expect(barOf('T').getEndX()).toBeCloseTo(xOf('2026-03-05T00:00'));
        release();

        expect(gantt.getState().entries[0].effort).toBe('5d');
    });

    test('grabbing the slack line starts no drag', () => {
        const slack = {
            timeZone: 'UTC',
            entries: [
                {
                    id: 'S',
                    start: { earliest: '2026-03-02' },
                    effort: '2d',
                    end: { latest: '2026-03-10' },
                },
            ],
        };
        const { wrapper, events, xOf, barOf, startOf, drag } =
            mountChain(slack);
        const line = wrapper.querySelector(
            '.bar-wrapper[data-id="S"] .slack-line',
        );
        const grab = xOf('2026-03-06T00:00');
        drag(
            line,
            grab,
            grab + xOf('2026-03-03T00:00') - xOf('2026-03-02T00:00'),
        )();

        expect(barOf('S').getX()).toBeCloseTo(xOf('2026-03-02T00:00'));
        expect(startOf('S')).toBe('2026-03-02T00:00:00Z');
        expect(events).toEqual([]);
    });

    test('a render mid-drag drops the limit line; the drag goes on', () => {
        const { gantt, wrapper, events, xOf, barOf, drag } = mountChain();
        const grab = xOf('2026-03-04T12:00');
        const pastLimit =
            grab + xOf('2026-03-02T00:00') - xOf('2026-03-04T00:00');
        const release = drag(barOf('B'), grab, pastLimit);
        expect(wrapper.querySelector('.drag-limit')).not.toBe(null);

        gantt.chart.render();
        expect(wrapper.querySelector('.drag-limit')).toBe(null);
        gantt.chart.$svg.dispatchEvent(pointer('mousemove', grab));
        gantt.chart.$svg.dispatchEvent(pointer('mousemove', pastLimit));
        expect(wrapper.querySelector('.drag-limit')).not.toBe(null);
        gantt.chart.$svg.dispatchEvent(pointer('mousemove', grab));
        release();
        expect(events).toEqual([]);
    });

    test('dependents move along before release', () => {
        const { wrapper, events, xOf, barOf, startOf, drag } = mountChain(
            chain,
            {
                glide: false,
            },
        );
        const handle = wrapper.querySelector(
            '.bar-wrapper[data-id="A"] .handle.right',
        );
        const release = drag(
            handle,
            xOf('2026-03-04T00:00'),
            xOf('2026-03-06T00:00'),
        );

        expect(barOf('A').getEndX()).toBeCloseTo(xOf('2026-03-06T00:00'));
        expect(barOf('B').getX()).toBeCloseTo(xOf('2026-03-06T00:00'));
        expect(startOf('B')).toBe('2026-03-04T00:00:00Z');
        expect(wrapper.querySelector('.drag-limit')).toBe(null);
        expect(events).toEqual([]);
        release();

        expect(startOf('B')).toBe('2026-03-06T00:00:00Z');
        expect(barOf('B').getX()).toBeCloseTo(xOf('2026-03-06T00:00'));
        expect(events).toHaveLength(1);
    });

    test('bars a drag no longer affects return to the State', () => {
        const { gantt, xOf, barOf, drag } = mountChain(chain, {
            glide: false,
        });
        const grab = xOf('2026-03-02T12:00');
        drag(
            barOf('A'),
            grab,
            grab + xOf('2026-03-04T00:00') - xOf('2026-03-02T00:00'),
        );
        expect(barOf('B').getX()).toBeCloseTo(xOf('2026-03-06T00:00'));

        gantt.chart.$svg.dispatchEvent(pointer('mousemove', grab));
        expect(barOf('B').getX()).toBeCloseTo(xOf('2026-03-04T00:00'));
    });

    test('a drag returned to its start sends no request', () => {
        const { events, xOf, barOf, startOf, drag } = mountChain();
        const grab = xOf('2026-03-02T12:00');
        drag(
            barOf('A'),
            grab,
            grab + xOf('2026-03-04T00:00') - xOf('2026-03-02T00:00'),
            grab,
        )();
        expect(events).toEqual([]);
        expect(startOf('A')).toBe('2026-03-02T00:00:00Z');
        expect(barOf('A').getX()).toBeCloseTo(xOf('2026-03-02T00:00'));
    });

    test('a bar off the snap steps dragged out and back sends no request', () => {
        const unaligned = {
            timeZone: 'UTC',
            entries: [
                {
                    id: 'U',
                    start: { earliest: '2026-03-02T10:00' },
                    effort: '2d',
                },
            ],
        };
        const { events, xOf, barOf, startOf, drag } = mountChain(unaligned);
        const grab = xOf('2026-03-02T12:00');
        drag(
            barOf('U'),
            grab,
            grab + xOf('2026-03-04T00:00') - xOf('2026-03-02T00:00'),
            grab,
        )();
        expect(events).toEqual([]);
        expect(startOf('U')).toBe('2026-03-02T10:00:00Z');
    });

    test('a progress drag returned to its start sends no request', () => {
        const partial = {
            timeZone: 'UTC',
            entries: [
                {
                    id: 'T',
                    start: { earliest: '2026-03-02' },
                    effort: '3d',
                    progress: 33.3,
                },
            ],
        };
        const { wrapper, gantt, events, xOf, drag } = mountChain(partial);
        const handle = wrapper.querySelector(
            '.bar-wrapper[data-id="T"] .handle.progress',
        );
        const grab = parseFloat(handle.getAttribute('cx'));
        drag(handle, grab, xOf('2026-03-04T00:00'), grab)();
        expect(events).toEqual([]);
        expect(gantt.core.state.entry('T').progress).toBe(33.3);
    });

    test('the progress handle sets progress and leaves the bar where it is', () => {
        const started = {
            timeZone: 'UTC',
            entries: [
                { id: 'T', start: { earliest: '2026-03-02' }, effort: '4d' },
            ],
        };
        const { wrapper, gantt, events, xOf, barOf, drag } = mountChain(
            started,
            { now: '2026-03-04' },
        );
        expect(barOf('T').getEndX()).toBeCloseTo(xOf('2026-03-06T00:00'));
        const handle = wrapper.querySelector(
            '.bar-wrapper[data-id="T"] .handle.progress',
        );
        // Half-way along the handle's range is the bar's middle.
        const release = drag(
            handle,
            +handle.getAttribute('cx'),
            xOf('2026-03-04T00:00'),
        );

        expect(barOf('T').getEndX()).toBeCloseTo(xOf('2026-03-06T00:00'));
        expect(events).toEqual([]);
        release();

        expect(gantt.core.state.entry('T').progress).toBe(50);
        expect(barOf('T').getEndX()).toBeCloseTo(xOf('2026-03-06T00:00'));
        expect(events).toHaveLength(1);
    });
});

describe('scroll range', () => {
    const years = {
        timeZone: 'UTC',
        entries: [
            {
                id: 'A',
                name: 'A',
                start: { earliest: '2026-01-05' },
                effort: '1d',
            },
            {
                id: 'B',
                name: 'B',
                start: { earliest: '2028-01-05' },
                effort: '1d',
            },
        ],
    };

    test('reaches the last end of entries two years apart in Hour view', () => {
        const { gantt } = mountGantt(years, { view_mode: 'Hour' });
        const { viewport } = gantt.chart;
        const end = Temporal.Instant.from('2028-01-06T00:00:00Z');
        expect(viewport.dateToX(end)).toBeLessThan(viewport.getSvgWidthPx());
        expect(
            gantt.chart.$svg
                .querySelector('.grid-background')
                .getAttribute('width'),
        ).toBe(String(viewport.getSvgWidthPx()));
    });

    test('re-renders when an edit moves an entry past the range', () => {
        const { gantt } = mountGantt(years, { view_mode: 'Hour' });
        const before = gantt.chart.viewport.getSvgWidthPx();
        gantt.request({ type: 'move', id: 'B', from: '2030-01-05' });
        const { viewport } = gantt.chart;
        expect(viewport.getSvgWidthPx()).toBeGreaterThan(before);
        expect(
            viewport.dateToX(Temporal.Instant.from('2030-01-06T00:00:00Z')),
        ).toBeLessThan(viewport.getSvgWidthPx());
    });

    test('re-renders without view_change and keeps the scrolled-to date', () => {
        const { gantt } = mountGantt(years, { view_mode: 'Hour' });
        const { $container } = gantt.chart;
        $container.scrollLeft = 12345;
        const dateAt = () =>
            gantt.chart.viewport.xToDate($container.scrollLeft);
        const before = dateAt();
        const onViewChange = vi.fn();
        gantt.on('view_change', onViewChange);
        gantt.request({ type: 'move', id: 'B', from: '2030-01-05' });
        expect(onViewChange).not.toHaveBeenCalled();
        expect(dateAt().epochMilliseconds).toBe(before.epochMilliseconds);
    });
});

describe('overdue effort mark', () => {
    const spec = {
        timeZone: 'UTC',
        entries: [
            {
                id: 'T',
                name: 'Draft',
                start: { earliest: '2026-03-02' },
                effort: '4d',
                progress: 25,
            },
            {
                id: 'F',
                name: 'Future',
                start: { earliest: '2026-03-02' },
                effort: '4d',
            },
        ],
    };
    const markOf = (wrapper, id) =>
        wrapper.querySelector(
            `.bar-wrapper[data-id="${id}"] .overdue-effort:not([display="none"])`,
        );

    test('runs from the done part to now and is labelled', () => {
        const { gantt, wrapper } = mountGantt(spec, { now: '2026-03-04' });
        const { viewport } = gantt.chart;
        const mark = markOf(wrapper, 'T');
        const rect = mark.querySelector('rect');
        const x = (iso) => viewport.dateToX(Temporal.Instant.from(iso));
        expect(rect.getX()).toBeCloseTo(x('2026-03-03T00:00:00Z'));
        expect(rect.getX() + rect.getWidth()).toBeCloseTo(
            x('2026-03-04T00:00:00Z'),
        );
        expect(mark.querySelector('.overdue-effort-label').textContent).toBe(
            '1d overdue',
        );
        expect(mark.querySelector('title').textContent).toBe(
            'Draft has 1d of remaining effort before now: record progress or move it later.',
        );
    });

    test('is clipped to the bar', () => {
        const { wrapper } = mountGantt(spec, { now: '2026-03-20' });
        const bar = wrapper.querySelector('.bar-wrapper[data-id="T"] .bar');
        const rect = markOf(wrapper, 'T').querySelector('rect');
        expect(rect.getX() + rect.getWidth()).toBeCloseTo(
            bar.getX() + bar.getWidth(),
        );
    });

    test('updateOptions with now redraws the mark and the now line', () => {
        const { gantt, wrapper } = mountGantt(spec, { now: '2026-03-01' });
        expect(markOf(wrapper, 'T')).toBe(null);
        gantt.updateOptions({ now: '2026-03-04' });
        const x = (iso) =>
            gantt.chart.viewport.dateToX(Temporal.Instant.from(iso));
        const rect = markOf(wrapper, 'T').querySelector('rect');
        expect(rect.getX() + rect.getWidth()).toBeCloseTo(
            x('2026-03-04T00:00:00Z'),
        );
        const line = wrapper.querySelector('.current-highlight');
        expect(parseFloat(line.style.left)).toBeCloseTo(
            x('2026-03-04T00:00:00Z'),
        );
    });

    test('is not shown without overdue effort', () => {
        const { wrapper } = mountGantt(spec, { now: '2026-03-01' });
        expect(markOf(wrapper, 'T')).toBe(null);
        expect(markOf(wrapper, 'F')).toBe(null);
    });

    test('leaves its label out where it does not fit', () => {
        const { wrapper } = mountGantt(spec, { now: '2026-03-03T02:00' });
        const label = markOf(wrapper, 'T').querySelector(
            '.overdue-effort-label',
        );
        expect(label.getAttribute('visibility')).toBe('hidden');
    });

    test('stays hidden over repeated updates when hidden text measures 0', () => {
        const { gantt, wrapper } = mountGantt(spec, {
            now: '2026-03-03T02:00',
        });
        const label = markOf(wrapper, 'T').querySelector(
            '.overdue-effort-label',
        );
        const measure = label.getBBox;
        label.getBBox = () =>
            label.getAttribute('display') === 'none'
                ? { width: 0 }
                : measure.call(label);
        const bar = gantt.chart.bars.get('T');
        bar.updateOverdueLabel();
        bar.updateOverdueLabel();
        expect(label.getAttribute('visibility')).toBe('hidden');
    });

    test('follows a changed now', () => {
        const { gantt, wrapper } = mountGantt(spec, { now: '2026-03-04' });
        expect(markOf(wrapper, 'T')).not.toBe(null);
        gantt.core.setNow(Temporal.Instant.from('2026-03-02T12:00:00Z'));
        expect(markOf(wrapper, 'T')).toBe(null);
        gantt.core.setNow(Temporal.Instant.from('2026-03-05T00:00:00Z'));
        const rect = markOf(wrapper, 'T').querySelector('rect');
        expect(rect.getWidth()).toBeGreaterThan(0);
    });
});

describe('chart dragFeel', () => {
    test('reads the current options and the media query on each call', () => {
        const { gantt } = mountGantt(stateSpec);
        expect(gantt.chart.dragFeel()).toEqual({
            snap: 'magnetic',
            rubber: true,
            glide: true,
        });

        gantt.updateOptions({ drag_rubber: false });
        expect(gantt.chart.dragFeel().rubber).toBe(false);

        vi.stubGlobal('matchMedia', () => ({ matches: true }));
        try {
            expect(gantt.chart.dragFeel()).toMatchObject({
                snap: 'step',
                glide: false,
            });
        } finally {
            vi.unstubAllGlobals();
        }
    });
});

describe('gap bars', () => {
    const buffered = {
        timeZone: 'UTC',
        entries: [
            {
                id: 'D',
                name: 'Design',
                start: { earliest: '2026-03-02' },
                effort: '2d',
            },
            {
                id: 'C',
                name: 'Content',
                start: { earliest: '1d after D.end' },
                effort: '2d',
                end: { latest: '1d before L.start' },
            },
            { id: 'L', name: 'Launch', start: { earliest: '2026-03-12' } },
        ],
    };
    const barsOf = (wrapper, id) =>
        wrapper.querySelector(`.bar-wrapper[data-id="${id}"]`);

    test('draws the gap beside the limited edge with a label and the hover text', () => {
        const { wrapper } = mountGantt(buffered);
        const gap = barsOf(wrapper, 'C').querySelector('.gap-bar');
        const bar = barsOf(wrapper, 'C').querySelector('.bar');
        expect(gap.getEndX()).toBeCloseTo(bar.getX());
        expect(gap.getHeight()).toBeLessThan(bar.getHeight());
        expect(
            barsOf(wrapper, 'C').querySelector('.gap-label').textContent,
        ).toBe('1d');
        expect(
            barsOf(wrapper, 'C').querySelector('.gap-bars title').textContent,
        ).toBe(
            'Content starts at least 1d after end of Design. Drag its handle to change the gap.',
        );
    });

    test('draws none for an entry without a gap', () => {
        const { wrapper } = mountGantt(buffered);
        expect(barsOf(wrapper, 'D').querySelector('.gap-bar')).toBe(null);
    });

    test('the gap bar follows a shown offset of its edge', () => {
        const { gantt, wrapper } = mountGantt(buffered);
        const bar = gantt.chart.bars.get('C');
        const gap = barsOf(wrapper, 'C').querySelector('.gap-bar');
        bar.showOffset({ start: 30, end: 50 });
        const group = gap.parentNode;
        expect(group.getAttribute('transform')).toBe('translate(30 0)');
        bar.showOffset({});
        expect(group.getAttribute('transform')).toBe('translate(0 0)');
    });
});

describe('option arrows', () => {
    const spec = {
        timeZone: 'UTC',
        entries: [
            {
                id: 'A',
                name: 'Design',
                start: { earliest: '2026-03-02' },
                effort: '2d',
            },
            {
                id: 'B',
                name: 'Content',
                start: { earliest: '1d after A.end' },
                end: { latest: '1d before C.start' },
                effort: '2d',
            },
            {
                id: 'C',
                name: 'Review',
                start: { earliest: '5d after A.end' },
                effort: '1d',
            },
            {
                id: 'G',
                name: 'Group',
                kind: 'group',
                start: { earliest: 'A.start' },
                end: { latest: 'C.end' },
            },
        ],
    };
    const arrows = (wrapper, selector = '') => [
        ...wrapper.querySelectorAll(`.arrow path${selector}`),
    ];
    const mount = (options) => mountGantt(spec, options);

    test("'edges' is the default and draws one arrow per anchor limit", () => {
        const { gantt, wrapper } = mount();
        expect(gantt.chart.options.arrows).toBe('edges');
        const pairs = arrows(wrapper)
            .map((path) => [
                path.dataset.from,
                path.dataset.to,
                path.classList.contains('latest') ? 'latest' : '',
            ])
            .sort();
        expect(pairs).toEqual([
            ['A', 'B', ''],
            ['A', 'C', ''],
            ['A', 'G', ''],
            ['C', 'B', 'latest'],
            ['C', 'G', ''],
        ]);
    });

    test("'entries' draws one arrow per anchor pair", () => {
        const { wrapper } = mount({ arrows: 'entries' });
        expect(arrows(wrapper).length).toBe(5);
        expect(arrows(wrapper, '.latest').length).toBe(0);
        expect(
            arrows(wrapper)
                .filter((path) => path.dataset.from === 'C')
                .map((path) => path.dataset.to),
        ).toEqual(['B', 'G']);
    });

    test('an arrow has a hover text by entry names', () => {
        const { wrapper } = mount();
        const titles = arrows(wrapper).map((path) => path.textContent);
        expect(titles).toContain(
            'Content starts at least 1d after end of Design.',
        );
        expect(titles).toContain(
            'Content ends at least 1d before start of Review.',
        );
    });

    test('an arrow ends where the gap bar ends and starts at the anchored edge', () => {
        const { wrapper, gantt } = mount();
        const bar = (id) => gantt.chart.bars.get(id);
        const arrow = arrows(wrapper, '[data-from="A"][data-to="B"]')[0];
        const d = arrow.getAttribute('d');
        const startX = +d.match(/^M ([\d.-]+)/)[1];
        const endX = +d.match(/H ([\d.-]+) m /)[1];
        expect(startX).toBeCloseTo(bar('A').getX() + bar('A').getWidth());
        const gap = wrapper.querySelector('.bar-wrapper[data-id="B"] .gap-bar');
        expect(endX).toBeCloseTo(+gap.getAttribute('x'));
    });

    test('an arrow follows the shown bar', () => {
        const { wrapper, gantt } = mount();
        const arrow = arrows(wrapper, '[data-from="A"][data-to="B"]')[0];
        const d = arrow.getAttribute('d');
        gantt.chart.bars.setDragOffset('A', { start: 30, end: 30 });
        expect(arrow.getAttribute('d')).not.toBe(d);
    });
    const ends = (path) => {
        const d = path.getAttribute('d');
        return {
            start: +d.match(/^M ([\d.-]+)/)[1],
            end: +d.match(/H ([\d.-]+) m /)[1],
        };
    };

    test('a latest arrow runs from the anchored edge into the limited edge from the right', () => {
        const { wrapper, gantt } = mount();
        const arrow = arrows(wrapper, '.latest')[0];
        const { start, end } = ends(arrow);
        const c = gantt.chart.bars.get('C');
        const gapBars = [
            ...wrapper.querySelectorAll('.bar-wrapper[data-id="B"] .gap-bar'),
        ];
        const outerEnd = Math.max(
            ...gapBars.map((rect) => +rect.getAttribute('x') + rect.getWidth()),
        );
        expect(start).toBeCloseTo(c.getX());
        expect(end).toBeCloseTo(outerEnd);
    });

    test('a start to start anchor to the left loops and stays horizontal at both ends', () => {
        const { wrapper, gantt } = mountGantt({
            timeZone: 'UTC',
            entries: [
                {
                    id: 'A',
                    name: 'A',
                    start: { earliest: '2026-03-10' },
                    effort: '2d',
                },
                {
                    id: 'B',
                    name: 'B',
                    start: { earliest: '5d before A.start' },
                    effort: '1d',
                },
            ],
        });
        const arrow = arrows(wrapper, '[data-from="A"][data-to="B"]')[0];
        const d = arrow.getAttribute('d');
        const a = gantt.chart.bars.get('A');
        const b = gantt.chart.bars.get('B');
        expect(b.getX()).toBeLessThan(a.getX());
        expect(d.startsWith(`M ${a.getX()} `)).toBe(true);
        expect(d).toMatch(/^M [\d.-]+ [\d.-]+ H /);
        const runs = [...d.matchAll(/H ([\d.-]+)/g)].map((m) => +m[1]);
        expect(runs[0]).toBeGreaterThan(a.getX());
        expect(runs[1]).toBeLessThan(runs.at(-1));
        expect(d).toMatch(/H [\d.-]+ m -?\d+ -?\d+ l [^]*$/);
    });

    test('an arrow keeps ending at the gap bar during a gap edit preview', () => {
        const { wrapper, gantt } = mount();
        const arrow = arrows(wrapper, '[data-from="A"][data-to="B"]')[0];
        const before = ends(arrow).end;
        const preview = gantt.core.preview({
            type: 'gap',
            id: 'B',
            edge: 'start',
            list: 'earliest',
            ref: { id: 'A', edge: 'end' },
            gap: Temporal.Duration.from('P2D'),
        });
        gantt.chart.bars.showPreview(preview, 'B');
        const gapBar = wrapper.querySelector(
            '.bar-wrapper[data-id="B"] .gap-bar',
        );
        const afterEnd = ends(arrow).end;
        expect(afterEnd).toBeCloseTo(+gapBar.getAttribute('x'));
        expect(afterEnd).toBeCloseTo(before);
    });
});
