import { afterEach } from 'vitest';
import Gantt from '../../src/gantt.js';

const CHAR_WIDTH = 8;
const LINE_HEIGHT = 12;
// Before every test date.
export const NOW = '2026-01-01T00:00:00Z';

/** happy-dom has no layout: text is measured as a fixed-width run. */
function getBBox() {
    return {
        x: 0,
        y: 0,
        width: CHAR_WIDTH * (this.textContent?.length ?? 0),
        height: LINE_HEIGHT,
    };
}
// happy-dom's SVGGraphicsElement has its own zero-sized getBBox.
for (const type of [SVGElement, SVGGraphicsElement])
    type.prototype.getBBox = getBBox;

const mounted = [];
afterEach(() => {
    for (const wrapper of mounted.splice(0)) wrapper.remove();
});

export function mountGantt(stateSpec, options) {
    const wrapper = document.createElement('div');
    document.body.appendChild(wrapper);
    mounted.push(wrapper);
    const gantt = new Gantt(wrapper, stateSpec, { now: NOW, ...options });
    return { gantt, wrapper };
}
