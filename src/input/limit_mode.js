/** The limit modifier's key. */
const LIMIT_KEY = 'Shift';

/**
 * The limit mode: while the limit modifier is held, the chart's container
 * has the class `limit-mode`, which shows the handles that write limits
 * (time and offset handles) in place of the resize handles.
 * @param {Chart} chart
 */
export function bindLimitMode(chart) {
    const container = chart.$container;
    const set = (on) => container.classList.toggle('limit-mode', on);
    document.addEventListener('keydown', (e) => {
        if (e.key === LIMIT_KEY) set(true);
    });
    document.addEventListener('keyup', (e) => {
        if (e.key === LIMIT_KEY) set(false);
    });
    // The key may have changed while the page had no focus.
    container.addEventListener('mousemove', (e) => set(e.shiftKey));
    window.addEventListener('blur', () => set(false));
}
