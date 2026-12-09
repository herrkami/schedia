/** Held, the limit modifier turns the limit mode on for as long as it is held. */
const LIMIT_KEY = 'Shift';
/** Toggles the limit mode; `LEAVE_KEY` turns it off. */
const TOGGLE_KEY = 'l';
const LEAVE_KEY = 'Escape';

/** The container the pointer entered last: `L` and Escape act on its chart only. */
let pointedContainer = null;

const typesText = (target) =>
    target instanceof HTMLElement &&
    (target.isContentEditable ||
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

/** Whether the limit mode of `chart` is on. */
export const inLimitMode = (chart) =>
    chart.$container.classList.contains('limit-mode');

/**
 * The limit mode: while it is on, the chart's container has the class
 * `limit-mode`, which shows the handles that write limits (time and offset
 * handles) in place of the resize handles and tones down the bars. `L`
 * toggles it in the chart the pointer entered last, Escape leaves it, and
 * holding Shift turns it on meanwhile.
 * A double-click on a set time handle or an offset section removes that
 * limit.
 * @param {Chart} chart
 * @param {Function} request - (edit) requests an edit through the facade
 */
export function bindLimitMode(chart, request) {
    const container = chart.$container;
    let toggled = false;
    let held = false;
    const show = () =>
        container.classList.toggle('limit-mode', toggled || held);
    const hold = (on) => {
        held = on;
        show();
    };
    document.addEventListener('keydown', (e) => {
        if (e.key === LIMIT_KEY) return hold(true);
        if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
        if (typesText(e.target) || pointedContainer !== container) return;
        if (e.key.toLowerCase() === TOGGLE_KEY) toggled = !toggled;
        else if (e.key === LEAVE_KEY) toggled = false;
        else return;
        show();
    });
    document.addEventListener('keyup', (e) => {
        if (e.key === LIMIT_KEY) hold(false);
    });
    container.addEventListener('mouseenter', () => {
        pointedContainer = container;
    });
    // The key may have changed while the page had no focus.
    container.addEventListener('mousemove', (e) => {
        if (e.shiftKey !== held) hold(e.shiftKey);
    });
    window.addEventListener('blur', () => hold(false));

    container.addEventListener('dblclick', (e) => {
        if (!inLimitMode(chart)) return;
        const edit = removalAt(chart, e.target);
        if (edit) request(edit);
    });
}

/** The edit that removes the limit drawn by `element`, or null. */
function removalAt(chart, element) {
    if (element.matches('.handle.time.set')) {
        const id = element.closest('.bar-wrapper')?.getAttribute('data-id');
        const edge = element.classList.contains('start') ? 'start' : 'end';
        return id ? { type: 'untime', id, edge } : null;
    }
    const arrow = chart.arrows?.withPart(element);
    return arrow ? { type: 'undepend', ...arrow.dependencyKey() } : null;
}
