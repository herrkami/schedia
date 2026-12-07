import { $ } from '../render/svg_utils';
import { Temporal } from '../time/temporal_utils.js';
import { progressAt } from '../render/progress.js';
import AutoScroll from './autoscroll.js';
import { magnetic, rubberBand, snapStepPx } from './feel.js';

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

/**
 * How far the dragged part shows from `drawnX`, where the preview draws it,
 * for the pointer-driven `x`; while the preview is clamped, damped by the
 * rubber band or held.
 */
export function dragOffsetPx({ x, drawnX, clamped, rubber }) {
    const offset = x - drawnX;
    if (!clamped) return offset;
    return rubber ? rubberBand(offset) : 0;
}

/** What a drag of each type moves, as `Bars#restEdges` names it: the start or end edge, or the progress end. */
const DRAGGED_EDGE = {
    move: 'start',
    'resize-left': 'start',
    'resize-right': 'end',
    progress: 'progress',
};

/** The offsets that show the part a drag of `type` moves `px` away. */
function edgeOffsets(type, px) {
    if (type === 'move') return { start: px, end: px };
    return { [DRAGGED_EDGE[type]]: px };
}

/** The px of one percent of progress along `scheduled`, gaps left out. */
function percentPx(viewport, scheduled) {
    const px = scheduled.reduce(
        (sum, { start, end }) =>
            sum + viewport.dateToX(end) - viewport.dateToX(start),
        0,
    );
    return px / 100;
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

/**
 * Whether a resize previewed at `previewed` for the snapped pointer
 * `position` is held at its minimum length: the dragged edge stays on the
 * far side of the pointer from the other edge.
 */
function atMinLength(type, previewed, position) {
    if (!type.startsWith('resize')) return false;
    const order = Temporal.Instant.compare(previewed, position);
    return type === 'resize-right' ? order > 0 : order < 0;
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
        // On the document, so a pointer beyond the chart keeps dragging.
        this._onMove = (e) => this._move(e);
        this._autoScroll = new AutoScroll(chart.$container, () =>
            this._moveTo(this._autoScroll.clientX),
        );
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
        $.on(svg, 'mouseup', () => this._end());
        // Also ends a drag released outside the chart.
        document.addEventListener('mouseup', () => this._end());
    }

    /** The chart x of a pointer at `clientX`, with the container's scroll. @private */
    _chartX(clientX) {
        const container = this.chart.$container;
        return (
            clientX -
            container.getBoundingClientRect().left +
            container.scrollLeft
        );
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
        const feel = this.chart.dragFeel();
        // Grabbed mid-motion, the drag goes on from where the bar is shown.
        const startX = bars.shownEdges(id)[DRAGGED_EDGE[type]];
        if (feel.snap === 'magnetic') bars.hold(id);
        else bars.drop(id);
        // Read like the pointer's positions, so a return to the grab point
        // matches even for a bar off the snap steps.
        const start = this._positionAt({ type, scheduled }, startX);
        document.addEventListener('mousemove', this._onMove);
        this._state = {
            type,
            id,
            scheduled,
            feel,
            pointerX: this._chartX(e.clientX),
            startX,
            start,
            position: start,
            edit: null,
            // Whether the preview stops where the slack ends.
            clamped: false,
            // The snap step at a snap point, for the magnetic map.
            step: {
                at: null,
                px:
                    type === 'progress'
                        ? percentPx(this.chart.viewport, scheduled)
                        : Infinity,
            },
            // A progress drag has no click to tell apart.
            dragging: type === 'progress',
        };
    }

    /** Previews the edit at the pointer's snapped position, once per change. @private */
    _move(e) {
        if (this._state) this._moveTo(e.clientX);
    }

    /** @private */
    _moveTo(clientX) {
        const state = this._state;
        const dx = this._chartX(clientX) - state.pointerX;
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
        this._autoScroll.follow(clientX);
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
        if (!edit) {
            state.edit = null;
            return;
        }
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
            Boolean(preview.refusal) ||
            atMinLength(state.type, previewed, position);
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
        const rest = bars.restEdges(state.id);
        if (state.feel.snap !== 'magnetic' || !rest) return;
        // The progress end stops at the bar's edges, short of the pointer.
        const pastBarEnds =
            state.type === 'progress' && (x < rest.start || x > rest.end);
        const px = dragOffsetPx({
            x: pastBarEnds ? x : this._magneticX(state, x),
            drawnX: rest[DRAGGED_EDGE[state.type]],
            clamped: state.clamped || pastBarEnds,
            rubber: state.feel.rubber,
        });
        bars.setDragOffset(state.id, edgeOffsets(state.type, px));
    }

    /**
     * The magnetic map of `x` around the nearest snap point. The progress
     * step is measured in available time, so a gap does not stretch it.
     * @private
     */
    _magneticX(state, x) {
        const { viewport } = this.chart;
        const { step } = state;
        if (state.type === 'progress') {
            const progress = progressAt(state.scheduled, viewport.xToDate(x));
            const fromSnap = (progress - Math.round(progress)) * step.px;
            return step.px > 0 ? magnetic(x, x - fromSnap, step.px) : x;
        }
        const snapX = viewport.dateToX(state.position);
        if (!step.at?.equals(state.position)) {
            step.at = state.position;
            step.px = snapStepPx((px) => this._positionAt(state, px), snapX);
        }
        return Number.isFinite(step.px) ? magnetic(x, snapX, step.px) : x;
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
        this._autoScroll.stop();
        document.removeEventListener('mousemove', this._onMove);

        this.chart.$container
            .querySelector('.visible')
            ?.classList.remove('visible');

        const { bars } = this.chart;
        // As instants: a granted request may render anew at another origin.
        const shownAt =
            state.feel.snap === 'magnetic' &&
            this._edgesAt(bars.shownEdges(state.id));
        const result = state.edit && this.chart.core.request(state.edit);
        // Granted changes are already redrawn through the change event.
        bars.endPreview(result?.changed ?? []);
        if (shownAt) bars.settle(state.id, this._edgesX(shownAt));
        if (result?.granted) this._dropped(state.id);
    }

    /** The instants at `edges` px, as `Bars#shownEdges` gives them. @private */
    _edgesAt(edges) {
        if (!edges) return null;
        const { viewport } = this.chart;
        return Object.fromEntries(
            Object.entries(edges).map(([name, x]) => [
                name,
                viewport.xToDate(x),
            ]),
        );
    }

    /** The px of `instants` from `_edgesAt` in the current viewport. @private */
    _edgesX(instants) {
        const { viewport } = this.chart;
        return Object.fromEntries(
            Object.entries(instants).map(([name, instant]) => [
                name,
                viewport.dateToX(instant),
            ]),
        );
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
