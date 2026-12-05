// @vitest-environment happy-dom
import { describe, expect, test, vi } from 'vitest';
import { mountGantt } from './dom.js';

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

    test('an invalid value is a problem, not an exception', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        mountGantt(task, { now: 'soon' });
        expect(warn).toHaveBeenCalledWith(
            'now: invalid value soon',
            expect.objectContaining({ code: 'invalid-option' }),
        );
        warn.mockRestore();
    });
});
