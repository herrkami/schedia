import { $ } from '../render/svg_utils';
import { progressAt, progressEnd } from '../render/progress.js';
import { magnetic, rubber, snapStepPx } from './feel.js';

/** Pointer travel beyond which a press is a drag, not a click. */
export const DRAG_THRESHOLD_PX = 10;

/** Time after a drop during which a double click opens nothing. */
const DROP_QUIET_MS = 1000;

/** Whether `release` stayed within the drag threshold of `press`. */
export function isClick(press, release) {
    if (!press) return false;
    const travel = Math.hypot(
        release.clientX - press.clientX,
        release.clientY - press.clientY,
    );
    return travel <= DRAG_THRESHOLD_PX;
}

/** A snap step this long means nothing snaps (`snapStepPx` found no flip). */
const UNSNAPPED_STEP_PX = 1e5;

/**
 * How far the dragged part shows from `drawnX`, where the preview draws it,
 * for the pointer-driven `x`; while the preview is clamped, damped by the
 * rubber band or held.
 */
export function shownOffset({ x, drawnX, clamped, rubber: rubberBand }) {
    const offset = x - drawnX;
    if (!clamped) return offset;
    return rubberBand ? rubber(offset) : 0;
}

/** Where `bar` draws the part a drag of `type` moves. */
function drawnX(type, bar) {
    if (type === 'move' || type === 'resize-left') return bar.getX();
    if (type === 'resize-right') return bar.getX() + bar.getWidth();
    return bar.getX() + bar.getProgressWidth();
}

/** The offsets that show the part a drag of `type` moves `offset` px away. */
function dragOffsets(type, offset) {
    if (type === 'move') return { start: offset, end: offset };
    if (type === 'resize-left') return { start: offset };
    if (type === 'resize-right') return { end: offset };
    return { progress: offset };
}

/** The x of `bar`'s start, end and progress end at rest. */
function restEdges(bar) {
    const x = bar.getX();
    return {
        start: x,
        end: x + bar.getWidth(),
        progress: x + bar.getProgressWidth(),
    };
}

/** The x of `bar`'s start, end and progress end as shown. */
function shownEdges(bar) {
    const rest = restEdges(bar);
    const { start, end, progress } = bar.shownOffset;
    return {
        start: rest.start + start,
        end: rest.end + end,
        progress: rest.progress + start + progress,
    };
}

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

/** The drag type a press on `element` starts. */
function dragType(element) {
    if (element.classList.contains('left')) return 'resize-left';
    if (element.classList.contains('right')) return 'resize-right';
    if (element.classList.contains('progress')) return 'progress';
    return 'move';
}

/**
 * Turns presses on bars and handles into edits: previews each snapped
 * position with `core.preview`, ends in one `core.request`.
 */
export default class Drag {
    /** @param {Chart} chart */
    constructor(chart) {
        this.chart = chart;
        this._state = null;
        // Id of the entry dropped in the last DROP_QUIET_MS.
        this.droppedId = null;
    }

    get active() {
        return this._state !== null;
    }

    /** @param {SVGElement} svg */
    bind(svg) {
        $.on(svg, 'mousedown', '.bar-wrapper, .handle', (e, element) => {
            // The slack line catches the pointer only for its hover text.
            if (e.target.closest('.slack')) return;
            this._start(e, element);
        });
        $.on(svg, 'mousemove', (e) => this._move(e));
        $.on(svg, 'mouseup', () => this._end());
        // Also ends a drag released outside the chart.
        document.addEventListener('mouseup', () => this._end());
    }

    /** @private */
    _start(e, element) {
        const { options, bars } = this.chart;
        const id = $.closest('.bar-wrapper', element)?.getAttribute('data-id');
        const bar = id && bars.get(id);
        if (!bar) return;

        const type = dragType(element);
        if (type === 'move' && (options.readonly || options.readonly_dates))
            return;
        if (!canDrag(type, bar.entry)) return;
        if (type.startsWith('resize')) element.classList.add('visible');

        this.chart.hidePopup();

        const { scheduled } = bar.entry;
        const startX = drawnX(type, bar);
        // Read like the pointer's positions, so a return to the grab point
        // matches even for a bar off the snap steps.
        const start = this._positionAt({ type, scheduled }, startX);
        this._state = {
            type,
            id,
            scheduled,
            pointerX: e.offsetX || e.layerX,
            startX,
            start,
            position: start,
            edit: null,
            // Whether the preview stops short of the pointer's position.
            clamped: false,
            // A progress drag has no click to tell apart.
            dragging: type === 'progress',
        };
    }

    /** Previews the edit at the pointer's snapped position, once per change. @private */
    _move(e) {
        const state = this._state;
        if (!state) return;

        const dx = (e.offsetX || e.layerX) - state.pointerX;
        if (!state.dragging && Math.abs(dx) > DRAG_THRESHOLD_PX)
            state.dragging = true;
        if (!state.dragging) return;

        this.chart.hidePopup();

        const x = state.startX + dx;
        const position = this._positionAt(state, x);
        if (!samePosition(position, state.position)) {
            state.position = position;
            this._preview(state, position);
        }
        this._showDragged(state, x);
    }

    /** @private */
    _preview(state, position) {
        const { core, bars } = this.chart;
        state.clamped = false;
        if (samePosition(position, state.start)) {
            state.edit = null;
            bars.showPreview(null, state.id);
            return;
        }
        const entry = core.state.entry(state.id);
        const edit = entry && dragEdit(state.type, entry, position);
        if (!edit) return;
        const preview = core.preview(edit);
        if (!preview.granted) {
            // Sent on release, to report the rejection.
            state.edit = edit;
            state.clamped = true;
            bars.showPreview(null, state.id);
            return;
        }
        const previewed = editPosition(preview.edit);
        state.clamped =
            Boolean(preview.cause) || !samePosition(previewed, position);
        // Clamped back to its start, the edit changes nothing.
        state.edit = samePosition(previewed, state.start) ? null : preview.edit;
        bars.showPreview(preview, state.id);
    }

    /**
     * Shows the dragged part at the magnetic map of `x`, off where the
     * snapped preview draws it.
     * @private
     */
    _showDragged(state, x) {
        const { bars } = this.chart;
        const { snap, rubber } = this.chart.motionOptions();
        const bar = bars.get(state.id);
        if (snap !== 'magnetic' || !bar) return;
        // Progress stops at the bar's ends without a clamp.
        const pastBar =
            state.type === 'progress' &&
            (x < bar.getX() || x > bar.getX() + bar.getWidth());
        const offset = shownOffset({
            x: this._magneticX(state, x),
            drawnX: drawnX(state.type, bar),
            clamped: state.clamped || pastBar,
            rubber,
        });
        bars.setDragOffset(state.id, dragOffsets(state.type, offset));
    }

    /** @private */
    _magneticX(state, x) {
        const { viewport } = this.chart;
        const snapped = (px) => {
            const position = this._positionAt(state, px);
            return state.type === 'progress'
                ? progressEnd(state.scheduled, position)
                : position;
        };
        const snapX = viewport.dateToX(snapped(x));
        const stepPx = snapStepPx(snapped, snapX);
        return stepPx < UNSNAPPED_STEP_PX ? magnetic(x, snapX, stepPx) : x;
    }

    /**
     * The snapped instant at `x` or, for progress, the progress at `x`
     * along the real ScheduledSlots.
     * @private
     */
    _positionAt({ type, scheduled }, x) {
        const instant = this.chart.viewport.xToDate(x);
        if (type !== 'progress') return this.chart.core.snap(instant);
        const progress = Math.round(progressAt(scheduled, instant));
        return Math.max(0, Math.min(100, progress));
    }

    /** Ends the drag with one request for the previewed edit, none if it ends where it started. @private */
    _end() {
        const state = this._state;
        if (!state) return;
        this._state = null;

        this.chart.$container
            .querySelector('.visible')
            ?.classList.remove('visible');

        const { bars } = this.chart;
        const bar = bars.get(state.id);
        const settles =
            state.dragging && this.chart.motionOptions().snap === 'magnetic';
        const shown = settles && bar && shownEdges(bar);
        const result = state.edit && this.chart.core.request(state.edit);
        // Granted changes are already redrawn through the change event.
        bars.endPreview(result?.changed ?? []);
        if (shown) this._settle(state.id, shown);
        if (result?.granted) this._dropped(state.id);
    }

    /** Springs the bar of `id` from the `shown` edges onto its place. @private */
    _settle(id, shown) {
        const { bars } = this.chart;
        const bar = bars.get(id);
        if (!bar) return;
        const rest = restEdges(bar);
        const start = shown.start - rest.start;
        bars.setDragOffset(id, {
            start,
            end: shown.end - rest.end,
            progress: shown.progress - rest.progress - start,
        });
        bars.motion.release(id);
    }

    /** @private */
    _dropped(id) {
        this.droppedId = id;
        clearTimeout(this._dropTimer);
        this._dropTimer = setTimeout(
            () => (this.droppedId = null),
            DROP_QUIET_MS,
        );
    }
}
