import Drag from './drag.js';
import { bindLimitMode } from './limit_mode.js';
import Pointer from './pointer.js';
import { bindScroll } from './scroll.js';
import Wiring from './wiring.js';

/**
 * Binds all pointer and scroll input of `chart`, once per chart.
 * @param {Chart} chart
 * @param {Function} emit - (name, payload) forwards host events
 * @param {Function} request - (edit) requests an edit through the facade
 */
export function bindInput(chart, emit, request) {
    const drag = new Drag(chart);
    drag.bind(chart.$svg);
    new Pointer(chart, drag, emit).bind(chart.$container);
    bindScroll(chart);
    bindLimitMode(chart, request);
    new Wiring(chart, request).bind(chart.$svg);
}
