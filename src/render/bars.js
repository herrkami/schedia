import { $, createSVG } from './svg_utils';
import Bar, { DRAG_THRESHOLD_PX, LABEL_GAP } from './bar';
import { describeLimit, scheduledEnd, scheduledStart } from '../core/index.js';
import { progressAt } from './progress.js';
import { entryNames, lateLimitEdge, lateOf } from './slack.js';

/** Groups follow their children; milestones have no duration or progress to drag. */
export function canDrag(type, entry) {
    if (entry.kind === 'group') return false;
    return entry.kind !== 'milestone' || type === 'move';
}

/**
 * The request for a drag to `position`, or null for a drag the entry does not
 * allow. `position` is the progress for `progress`, the snapped new end for
 * `resize-right` and the snapped new start otherwise.
 */
export function dragEdit(type, entry, position) {
    if (!canDrag(type, entry)) return null;
    const { id } = entry;
    if (type === 'progress') return { type, id, progress: position };
    if (type === 'move') return { type: 'move', id, from: position };
    if (type === 'resize-left') return { type: 'resize', id, from: position };
    return { type: 'resize', id, end: position };
}

/** Where `edit` puts what a drag moves, comparable to the drag's start. */
function editPosition(edit) {
    return edit.progress ?? edit.from ?? edit.end;
}

/** Instants or progress values. */
function samePosition(a, b) {
    return typeof a === 'number' ? a === b : a.equals(b);
}

/**
 * Bars - Collection manager for Bar objects
 *
 * Manages bar rendering, lookup, and drag/resize interactions.
 * A drag previews each snapped position with `core.preview` and ends in one
 * core request.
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

        this._layer = null;

        this._dragState = null;
        // Ids of the bars drawn from the current preview.
        this._previewed = new Set();
        this._$dragCause = null;
    }

    /**
     * Create one bar per entry and append them to the bar layer
     * @param {SVGElement} layer - The SVG layer to append bars to
     */
    render(layer) {
        this.clear();
        this._layer = layer;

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
        this._previewed.clear();
        this._$dragCause?.remove();
        this._$dragCause = null;
        this._dragState = null;
        this._hideCause();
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
     * Bind drag, resize and progress events to the SVG element
     * @param {SVGElement} svg - The SVG element to bind events to
     */
    bindDragEvents(svg) {
        $.on(svg, 'mousedown', '.bar-wrapper, .handle', (e, element) => {
            // The slack line catches the pointer only for its hover text.
            if (e.target.closest('.slack')) return;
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
     * Start a drag, resize or progress drag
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
            type = 'progress';
        } else if (options.readonly || options.readonly_dates) {
            return;
        }
        if (!canDrag(type, bar.entry)) return;

        this.chart.hidePopup();

        const { entry } = bar;
        const startX = {
            move: bar.getX(),
            'resize-left': bar.getX(),
            'resize-right': bar.getX() + bar.getWidth(),
            progress: bar.$bar_progress?.getEndX(),
        }[type];
        // Read like the pointer's positions, so a return to the grab point
        // matches even for a bar off the snap steps.
        const start = this._positionAt(
            { type, scheduled: entry.scheduled },
            startX,
        );
        this._dragState = {
            type,
            bar,
            scheduled: entry.scheduled,
            pointerX: e.offsetX || e.layerX,
            startX,
            start,
            position: start,
            edit: null,
            // A progress drag has no click to tell apart.
            dragging: type === 'progress',
        };
    }

    /**
     * Previews the edit at the pointer's snapped position, once per change.
     * @private
     */
    _onDragMove(e) {
        const state = this._dragState;
        if (!state) return;

        const dx = (e.offsetX || e.layerX) - state.pointerX;

        if (!state.dragging && Math.abs(dx) > DRAG_THRESHOLD_PX) {
            state.dragging = true;
        }
        if (!state.dragging) return;

        this.chart.hidePopup();

        const position = this._positionAt(state, state.startX + dx);
        if (samePosition(position, state.position)) return;
        state.position = position;

        if (samePosition(position, state.start)) {
            state.edit = null;
            this._showPreview(null);
            return;
        }
        const edit = dragEdit(state.type, state.bar.entry, position);
        const preview = this.core.preview(edit);
        if (!preview.granted) {
            // Sent on release, to report the rejection.
            state.edit = edit;
            this._showPreview(null);
            return;
        }
        // Clamped back to its start, the edit changes nothing.
        state.edit = samePosition(editPosition(preview.edit), state.start)
            ? null
            : preview.edit;
        this._showPreview(preview);
    }

    /**
     * The snapped instant at `x` or, for progress, the progress at `x`
     * along the real ScheduledSlots.
     * @private
     */
    _positionAt({ type, scheduled }, x) {
        const instant = this.chart.viewport.xToDate(x);
        if (type !== 'progress') return this.core.snap(instant);
        const progress = Math.round(progressAt(scheduled, instant));
        return Math.max(0, Math.min(100, progress));
    }

    /**
     * Draws the previewed entries and the clamp's cause; bars no longer in the
     * preview return to the State. `null` returns every bar.
     * @private
     */
    _showPreview(preview) {
        const values = new Map(preview?.entries);
        const { bar } = this._dragState ?? {};
        if (preview?.edit.type === 'progress') {
            const { id, progress } = preview.edit;
            values.set(id, { ...values.get(id), progress });
        }
        for (const id of this._previewed) {
            if (!values.has(id)) this.get(id)?.showPreview(null);
        }
        for (const [id, entryValues] of values) {
            this.get(id)?.showPreview(entryValues);
        }
        this._previewed = new Set(values.keys());
        this._drawDragCause(preview?.cause, bar);
    }

    /**
     * The line at the anchor that stops the drag, in the dragged bar's row,
     * labelled with the anchor by entry names and linked to the anchored
     * edge.
     * @private
     */
    _drawDragCause(cause, bar) {
        this._$dragCause?.remove();
        this._$dragCause = null;
        this._hideCause();
        if (!cause) return;
        const x = this.chart.viewport.dateToX(cause.instant);
        this._showCause(bar, x, {
            id: cause.limit.ref,
            edge: cause.limit.edge,
        });
        const y = bar.getY();
        const reach = this.chart.options.padding / 2;
        this._$dragCause = createSVG('g', { append_to: this._layer });
        createSVG('line', {
            x1: x,
            x2: x,
            y1: y - reach,
            y2: y + bar.getHeight() + reach,
            class: 'drag-limit',
            append_to: this._$dragCause,
        });
        createSVG('text', {
            x: x + LABEL_GAP,
            y: y - LABEL_GAP,
            class: 'drag-limit-label',
            append_to: this._$dragCause,
        }).textContent = describeLimit(
            cause.limit,
            this.chart.timeZone,
            entryNames(this.core.state),
        );
    }

    /**
     * Links `x` in `bar`'s row to the `edge` of entry `id` with a
     * `.cause-link` line and marks that entry's bar with `cause`.
     * @private
     */
    _showCause(bar, x, { id, edge }) {
        this._hideCause();
        const target = this.get(id);
        const entry = this.core.state.entry(id);
        const instant =
            entry &&
            (edge === 'start' ? scheduledStart(entry) : scheduledEnd(entry));
        if (!target || !instant) return;
        const middle = (b) => b.getY() + b.getHeight() / 2;
        this._$cause = createSVG('line', {
            x1: x,
            y1: middle(bar),
            x2: this.chart.viewport.dateToX(instant),
            y2: middle(target),
            class: 'cause-link',
            append_to: this._layer,
        });
        target.group.classList.add('cause');
        this._causeBar = target;
    }

    /** @private */
    _hideCause() {
        this._$cause?.remove();
        this._$cause = null;
        this._causeBar?.group.classList.remove('cause');
        this._causeBar = null;
    }

    /**
     * Hovering a late mark links its limit to the entry that sets it.
     * @param {SVGElement} svg
     */
    bindCauseEvents(svg) {
        $.on(svg, 'mouseover', '.late', (e, late) => {
            if (this._dragState) return;
            const id = $.closest('.bar-wrapper', late)?.getAttribute('data-id');
            const bar = id && this.get(id);
            const mark = bar && lateOf(this.core.state, bar.entry);
            const cause = mark && lateLimitEdge(mark.cause);
            if (cause)
                this._showCause(
                    bar,
                    this.chart.viewport.dateToX(mark.from),
                    cause,
                );
        });
        $.on(svg, 'mouseout', '.late', () => {
            if (!this._dragState) this._hideCause();
        });
    }

    /**
     * Ends the drag with one request for the previewed edit, none if the
     * drag ends where it started.
     * @private
     */
    _endDrag() {
        const state = this._dragState;
        if (!state) return;

        this.chart.$container
            .querySelector('.visible')
            ?.classList?.remove?.('visible');

        const { bar, edit } = state;
        const result = edit && this.core.request(edit);
        this._dragState = null;
        // Granted changes are already redrawn through the change event.
        for (const id of result?.changed ?? []) this._previewed.delete(id);
        this._showPreview(null);
        if (result?.granted) bar.setActionCompleted();
    }
}
