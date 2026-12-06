import { $ } from '../render/svg_utils';
import { progressAt } from '../render/progress.js';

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
        const startX = {
            move: bar.getX(),
            'resize-left': bar.getX(),
            'resize-right': bar.getX() + bar.getWidth(),
            progress: bar.$bar_progress?.getEndX(),
        }[type];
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

        const position = this._positionAt(state, state.startX + dx);
        if (samePosition(position, state.position)) return;
        state.position = position;

        const { core, bars } = this.chart;
        if (samePosition(position, state.start)) {
            state.edit = null;
            bars.showPreview(null);
            return;
        }
        const entry = core.state.entry(state.id);
        const edit = entry && dragEdit(state.type, entry, position);
        if (!edit) return;
        const preview = core.preview(edit);
        if (!preview.granted) {
            // Sent on release, to report the rejection.
            state.edit = edit;
            bars.showPreview(null);
            return;
        }
        // Clamped back to its start, the edit changes nothing.
        state.edit = samePosition(editPosition(preview.edit), state.start)
            ? null
            : preview.edit;
        bars.showPreview(preview, state.id);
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

        const result = state.edit && this.chart.core.request(state.edit);
        // Granted changes are already redrawn through the change event.
        this.chart.bars.endPreview(result?.changed ?? []);
        if (result?.granted) this._dropped(state.id);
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
