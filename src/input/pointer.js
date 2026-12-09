import { $ } from '../render/svg_utils';
import { lateLimitEdge } from '../render/slack.js';
import { HOVER_ONLY, WIRING_ONLY, isClick } from './drag.js';

const POPUP_DELAY_MS = 200;
const HIGHLIGHT_LABEL_DELAY_MS = 300;
const DOUBLE_TAP_MS = 300;

/** Whether a mouseover/mouseout on `element` came from outside it. */
function crosses(e, element) {
    return !element.contains(e.relatedTarget);
}

/** The pointer's position in the event target's coordinates. */
function offset(e) {
    return { x: e.offsetX || e.layerX, y: e.offsetY || e.layerY };
}

/**
 * Clicks and hovers on bars, late marks, the grid and highlight shades:
 * popups, cause links, host events.
 */
export default class Pointer {
    /**
     * @param {Chart} chart
     * @param {Drag} drag - Hovers wait while it is active
     * @param {Function} emit - (name, payload) forwards host events
     */
    constructor(chart, drag, emit) {
        this.chart = chart;
        this.drag = drag;
        this.emit = emit;
    }

    /** @param {HTMLElement} container - holds the SVG and the date labels */
    bind(container) {
        this._bindBars(container);
        this._bindLateMarks(container);
        this._bindGrid(container);
    }

    /** The bar of a valid entry under `element`. @private */
    _bar(element) {
        const id = $.closest('.bar-wrapper', element)?.getAttribute('data-id');
        const bar = id && this.chart.bars?.get(id);
        return bar && !bar.entry.display.invalid ? bar : null;
    }

    /** @private */
    _showPopup(bar, e) {
        this.chart.showPopup({
            ...offset(e),
            entry: bar.entry,
            target: bar.$bar,
        });
    }

    /** @private */
    _doubleClick(bar) {
        if (this.drag.droppedId === bar.entry.id) return;
        this.chart.revealPopup();
        this.emit('double_click', { entry: bar.entry });
    }

    /** @private */
    _bindBars(container) {
        const { chart } = this;
        const on = (event, callback) =>
            $.on(container, event, '.bar-wrapper', (e, wrapper) => {
                const bar = this._bar(wrapper);
                if (bar) callback(e, bar, wrapper);
            });
        const onPress = (event, callback) =>
            on(event, (e, ...args) => {
                if (!e.target.closest(`${HOVER_ONLY}, ${WIRING_ONLY}`))
                    callback(e, ...args);
            });

        on('mouseover', (e, bar) =>
            this.emit('hover', {
                entry: bar.entry,
                x: e.screenX,
                y: e.screenY,
                event: e,
            }),
        );

        let press = null;
        onPress('mousedown', (e) => {
            press = { clientX: e.clientX, clientY: e.clientY };
        });
        on('mouseup', (e, bar) => {
            const wasClick = isClick(press, e);
            press = null;
            if (!wasClick || chart.options.popup_on !== 'click') return;
            // A click on the progress handle is a progress drag.
            if (e.target === bar.$handle_progress) return;
            this._showPopup(bar, e);
        });

        let hoverTimer;
        on('mouseover', (e, bar, wrapper) => {
            if (!crosses(e, wrapper)) return;
            hoverTimer = setTimeout(() => {
                if (chart.options.popup_on === 'hover') this._showPopup(bar, e);
                bar.showDateHighlight(true);
            }, POPUP_DELAY_MS);
        });
        on('mouseout', (e, bar, wrapper) => {
            if (!crosses(e, wrapper)) return;
            clearTimeout(hoverTimer);
            if (chart.options.popup_on === 'hover') chart.hidePopup();
            bar.showDateHighlight(false);
        });

        onPress('click', (e, bar) => this.emit('click', { entry: bar.entry }));
        onPress('dblclick', (e, bar) => this._doubleClick(bar));

        let tappedOnce = false;
        on('touchstart', (e, bar) => {
            if (!tappedOnce) {
                tappedOnce = true;
                setTimeout(() => (tappedOnce = false), DOUBLE_TAP_MS);
                return;
            }
            e.preventDefault();
            this._doubleClick(bar);
        });
    }

    /** Hovering a late mark links its limit to the entry that sets it. @private */
    _bindLateMarks(container) {
        $.on(container, 'mouseover', '.late', (e, late) => {
            if (this.drag.active) return;
            const bar = this._bar(late);
            const mark = bar?.late;
            const cause = mark && lateLimitEdge(mark.cause);
            if (cause)
                this.chart.bars.showCause(
                    bar,
                    this.chart.viewport.dateToX(mark.from),
                    cause,
                );
        });
        $.on(container, 'mouseout', '.late', () => {
            if (!this.drag.active) this.chart.bars.hideCause();
        });
    }

    /** @private */
    _bindGrid(container) {
        $.on(
            container,
            'click',
            '.grid-row, .date-labels, .unavailable-shade, .highlight-shade',
            () => {
                this.chart.unselectAll();
                this.chart.hidePopup();
            },
        );

        let labelTimer;
        $.on(container, 'mouseover', '.highlight-shade', (e, shade) => {
            if (!crosses(e, shade)) return;
            labelTimer = setTimeout(() => {
                const { x, y } = offset(e);
                this.chart.grid.showHighlightLabel(shade, x, y);
            }, HIGHLIGHT_LABEL_DELAY_MS);
        });
        $.on(container, 'mouseout', '.highlight-shade', (e, shade) => {
            if (!crosses(e, shade)) return;
            clearTimeout(labelTimer);
            this.chart.grid.showHighlightLabel(shade, null);
        });
    }
}
