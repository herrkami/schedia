import { $ } from './svg_utils';
import Bar from './bar';

/** Groups follow their children; milestones have no duration to resize. */
export function canDrag(type, entry) {
    if (entry.kind === 'group') return false;
    return entry.kind !== 'milestone' || type === 'move';
}

/**
 * The request ending a drag, or null for a drag the entry does not allow.
 * `instant` is the snapped new start for `move` and `resize-left`, the snapped
 * new end for `resize-right`.
 */
export function dragEdit(type, entry, instant) {
    if (!canDrag(type, entry)) return null;
    const { id } = entry;
    if (type === 'move') return { type: 'move', id, from: instant };
    if (type === 'resize-left') return { type: 'resize', id, from: instant };
    return { type: 'resize', id, end: instant };
}

/**
 * Bars - Collection manager for Bar objects
 *
 * Manages bar rendering, lookup, and drag/resize interactions.
 * Drags preview with `core.snap` and end in one core request.
 */
export default class Bars {
    /**
     * @param {Chart} chart - The owning chart
     */
    constructor(chart) {
        this.chart = chart;
        this.core = chart.core;
        this._bars = [];
        this._byEntryId = new Map();

        // Drag/resize state
        this._dragState = null;
    }

    /**
     * Create one bar per entry and append them to the bar layer
     * @param {SVGElement} layer - The SVG layer to append bars to
     */
    render(layer) {
        this.clear();

        for (const [row, entry] of this.core.state.entries.entries()) {
            const bar = new Bar(this.chart, entry, row);
            layer.appendChild(bar.group);
            this._bars.push(bar);
            this._byEntryId.set(entry.id, bar);
        }
    }

    /**
     * Moves the bars of the given entries, and their arrows, to the entries'
     * current schedule. Ids without a bar (or bars without an entry) wait for
     * the next full render.
     * @param {Iterable<string>} ids
     */
    refresh(ids) {
        for (const id of ids) {
            const bar = this.get(id);
            const entry = this.core.state.entry(id);
            if (!bar || !entry) continue;
            bar.entry = entry;
            bar.reposition();
        }
    }

    /**
     * Get bar by entry ID
     * @param {string} id
     * @returns {Bar|undefined}
     */
    get(id) {
        return this._byEntryId.get(id);
    }

    /**
     * Get all bars
     * @returns {Bar[]}
     */
    getAll() {
        return this._bars;
    }

    /**
     * Clear all bars
     */
    clear() {
        this._bars = [];
        this._byEntryId.clear();
    }

    /**
     * Get the pixel extents of all bars (bounding box extremes).
     * @returns {{ minBarStartPx: number, maxBarStartPx: number, maxBarEndPx: number }}
     */
    getExtentsPx() {
        if (!this._bars.length)
            return { minBarStartPx: 0, maxBarStartPx: 0, maxBarEndPx: 0 };

        let { x, width } = this._bars[0].group.getBBox();
        let minBarStartPx = x;
        let maxBarStartPx = x;
        let maxBarEndPx = x + width;

        for (const bar of this._bars) {
            const bbox = bar.group.getBBox();
            if (bbox.x < minBarStartPx) minBarStartPx = bbox.x;
            if (bbox.x > maxBarStartPx) maxBarStartPx = bbox.x;
            if (bbox.x + bbox.width > maxBarEndPx)
                maxBarEndPx = bbox.x + bbox.width;
        }

        return { minBarStartPx, maxBarStartPx, maxBarEndPx };
    }

    // =========================================================================
    // DRAG/RESIZE EVENT HANDLING
    // =========================================================================

    /**
     * Bind drag and resize events to the SVG element
     * @param {SVGElement} svg - The SVG element to bind events to
     */
    bindDragEvents(svg) {
        $.on(svg, 'mousedown', '.bar-wrapper, .handle', (e, element) => {
            this._startDrag(e, element);
        });

        $.on(svg, 'mousemove', (e) => {
            this._onDragMove(e);
        });

        $.on(svg, 'mouseup', () => {
            this._endDrag();
        });

        // Also end drag if mouse leaves the document
        document.addEventListener('mouseup', () => {
            if (this._dragState) {
                this._endDrag();
            }
        });
    }

    /**
     * Start a drag or resize operation
     * @private
     */
    _startDrag(e, element) {
        const { options } = this.chart;
        const barWrapper = $.closest('.bar-wrapper', element);
        if (!barWrapper) return;

        const bar = this.get(barWrapper.getAttribute('data-id'));
        if (!bar) return;

        let type = 'move';
        if (element.classList.contains('left')) {
            type = 'resize-left';
            element.classList.add('visible');
        } else if (element.classList.contains('right')) {
            type = 'resize-right';
            element.classList.add('visible');
        } else if (element.classList.contains('progress')) {
            // Progress is handled separately
            return;
        } else if (options.readonly || options.readonly_dates) {
            return;
        }
        if (!canDrag(type, bar.entry)) return;

        this.chart.hidePopup();

        this._dragState = {
            type,
            bar,
            startX: e.offsetX || e.layerX,
            ox: bar.getX(),
            owidth: bar.getWidth(),
            instant: null,
            dragging: false, // Becomes true after threshold movement
        };
    }

    /**
     * Preview the dragged bar at snapped positions; dependents stay put.
     * @private
     */
    _onDragMove(e) {
        const state = this._dragState;
        if (!state) return;

        const rawDx = (e.offsetX || e.layerX) - state.startX;

        // Detect if actually dragging (threshold for click vs drag)
        if (!state.dragging && Math.abs(rawDx) > 10) {
            state.dragging = true;
        }
        if (!state.dragging) return;

        this.chart.hidePopup();

        const { viewport } = this.chart;
        const snapped = (x) => this.core.snap(viewport.xToDate(x));
        const { type, bar, ox, owidth } = state;

        if (type === 'move' || type === 'resize-left') {
            state.instant = snapped(ox + rawDx);
            const x = viewport.dateToX(state.instant);
            bar.updateBarPosition(
                type === 'move' ? { x } : { x, width: ox + owidth - x },
            );
        } else {
            state.instant = snapped(ox + owidth + rawDx);
            bar.updateBarPosition({
                width: viewport.dateToX(state.instant) - ox,
            });
        }
    }

    /**
     * End the drag with one request; a rejected one snaps the bar back.
     * @private
     */
    _endDrag() {
        const state = this._dragState;
        if (!state) return;

        this.chart.$container
            .querySelector('.visible')
            ?.classList?.remove?.('visible');

        this._dragState = null;

        const { type, bar, instant } = state;
        const edit = instant && dragEdit(type, bar.entry, instant);
        if (edit) this._send(edit, bar);
    }

    /** @private */
    _send(edit, bar) {
        const result = this.core.request(edit);
        if (result.granted) bar.setActionCompleted();
        else bar.reposition();
    }

    /**
     * Bind progress drag events to the SVG element
     * @param {SVGElement} svg - The SVG element to bind events to
     */
    bindProgressEvents(svg) {
        let progressState = null;

        $.on(svg, 'mousedown', '.handle.progress', (e, handle) => {
            const barWrapper = $.closest('.bar-wrapper', handle);
            const id = barWrapper.getAttribute('data-id');
            const bar = this.get(id);
            if (!bar) return;

            const $bar_progress = bar.$bar_progress;
            const $bar = bar.$bar;

            progressState = {
                bar,
                $bar_progress,
                startX: e.offsetX || e.layerX,
                owidth: $bar_progress.getWidth(),
                minDx: -$bar_progress.getWidth(),
                maxDx: $bar.getWidth() - $bar_progress.getWidth(),
                finaldx: 0,
            };
        });

        $.on(svg, 'mousemove', (e) => {
            if (!progressState) return;

            const { $bar_progress, startX, owidth, minDx, maxDx, bar } =
                progressState;
            const currentX = e.offsetX || e.layerX;
            let dx = currentX - startX;

            // Clamp to valid range
            dx = Math.max(minDx, Math.min(maxDx, dx));

            $bar_progress.setAttribute('width', owidth + dx);
            $.attr(bar.$handle_progress, 'cx', $bar_progress.getEndX());

            progressState.finaldx = dx;
        });

        $.on(svg, 'mouseup', () => {
            if (!progressState || !progressState.finaldx) {
                progressState = null;
                return;
            }

            const { bar } = progressState;
            progressState = null;
            this._send(
                {
                    type: 'progress',
                    id: bar.entry.id,
                    progress: bar.computeProgressFromPosition(),
                },
                bar,
            );
        });
    }
}
