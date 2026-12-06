// @vitest-environment happy-dom
import { describe, expect, test, vi } from 'vitest';
import { mountGantt } from './dom.js';
import { Temporal } from '../../src/time/temporal_utils.js';

const stateSpec = {
    timeZone: 'UTC',
    entries: [
        { id: 'T', name: 'Task', from: '2026-03-02', effort: '3d' },
        { id: 'M', name: 'Milestone', kind: 'milestone', until: '2026-03-10' },
        {
            id: 'G',
            name: 'Group',
            kind: 'group',
            from: 'T.start',
            until: 'T.end',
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
        entries: [{ id: 'T', from: '2026-03-02', effort: '2d' }],
    };
    const startOf = (gantt) =>
        gantt.core.state.entry('T').scheduled[0].start.toString();

    test('a time string in the State time zone places remaining effort from now', () => {
        const { gantt } = mountGantt(task, { now: '2026-03-10' });
        expect(startOf(gantt)).toBe('2026-03-10T00:00:00Z');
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
        expect(startOf(gantt)).toBe('2026-03-10T00:00:00Z');
        expect(changes).toHaveLength(1);
        expect([...changes[0].changed]).toEqual(['T']);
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

describe('now line and labelled marks', () => {
    const marks = {
        timeZone: 'UTC',
        entries: [
            {
                id: 'L',
                name: 'Late',
                from: '2026-03-02',
                effort: '5d',
                until: '2026-03-04',
            },
            {
                id: 'S',
                name: 'Slack',
                from: '2026-03-02',
                effort: '2d',
                until: '2026-03-10',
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

    test('an overdue entry shows its lateness and what sets its latest end', () => {
        const { wrapper } = mountGantt(marks, { now: '2026-03-02' });
        const bar = wrapper.querySelector('.bar-wrapper[data-id="L"]');
        expect(bar.querySelector('.overdue-label').textContent).toMatch(
            / late$/,
        );
        expect(bar.querySelector('.overdue-bound-label').textContent).toMatch(
            /^until /,
        );
    });

    test('a slack entry ends its slack line in a tick at the latest end', () => {
        const { gantt, wrapper } = mountGantt(marks, { now: '2026-03-02' });
        const bar = wrapper.querySelector('.bar-wrapper[data-id="S"]');
        const tick = bar.querySelector('.slack-tick');
        const latestEnd = gantt.core.state.entries.find(
            (e) => e.id === 'S',
        ).latestEnd;
        expect(parseFloat(tick.getAttribute('x1'))).toBeCloseTo(
            gantt.chart.viewport.dateToX(latestEnd),
        );
        expect(bar.querySelector('.slack-label').textContent).toMatch(
            /^\+.* slack$/,
        );
    });

    test('leaves labels out where they do not fit', () => {
        const narrow = {
            timeZone: 'UTC',
            entries: [
                {
                    id: 'L',
                    from: '2026-03-02',
                    effort: '1d',
                    until: '2026-03-02T20:00',
                },
                {
                    id: 'S',
                    from: '2026-03-02',
                    effort: '2d',
                    until: '2026-03-04T02:00',
                },
            ],
        };
        const { wrapper } = mountGantt(narrow, { now: '2026-03-02' });
        const late = wrapper.querySelector('.bar-wrapper[data-id="L"]');
        const slack = wrapper.querySelector('.bar-wrapper[data-id="S"]');
        expect(late.querySelector('.overdue-shade')).not.toBe(null);
        expect(
            late.querySelector('.overdue-label').getAttribute('display'),
        ).toBe('none');
        expect(slack.querySelector('.slack-line')).not.toBe(null);
        expect(slack.querySelector('.slack-label')).toBe(null);
    });
});
