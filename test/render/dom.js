import Gantt from '../../src/gantt.js';

const CHAR_WIDTH = 8;
const LINE_HEIGHT = 12;

/** happy-dom has no layout: text is measured as a fixed-width run. */
function stubTextBox() {
    SVGElement.prototype.getBBox = function getBBox() {
        return {
            x: 0,
            y: 0,
            width: CHAR_WIDTH * (this.textContent?.length ?? 0),
            height: LINE_HEIGHT,
        };
    };
}

export function mountGantt(stateSpec, options) {
    stubTextBox();
    const wrapper = document.createElement('div');
    document.body.appendChild(wrapper);
    const gantt = new Gantt(wrapper, stateSpec, options);
    return { gantt, wrapper };
}
