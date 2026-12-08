import { $ } from '../render/svg_utils';
import { Temporal } from '../time/temporal_utils.js';
import { progressAt } from '../render/progress.js';
import AutoScroll from './autoscroll.js';
import { magnetic, rubberBand, snapStepPx } from './feel.js';

/** Pointer travel beyond which a press is a drag, not a click. */
export const DRAG_THRESHOLD_PX = 10;

/** Time after a drop during which a double click opens nothing. */
const DROP_QUIET_MS = 1000;

/** Time per frame for checking a drag's steps; a frame checks at least one. */
export const STEP_BUDGET_MS = 8;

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
export function dragShiftPx({ x, drawnX, clamped, rubber }) {
    const shift = x - drawnX;
    if (!clamped) return shift;
    return rubber ? rubberBand(shift) : 0;
}

/** What a drag of each type moves, as `Bars#restEdges` names it: the start or end edge, or the progress end. */
const DRAGGED_EDGE = {
    move: 'start',
    'resize-left': 'start',
    'resize-right': 'end',
    progress: 'progress',
    'time-start': 'start',
    'time-end': 'end',
    'time-both': 'start',
};

/** The drag types that write a time limit, and the edge each writes. */
const TIME_EDGE = {
    'time-start': 'start',
    'time-end': 'end',
    'time-both': 'both',
};

/**
 * Whether a drag of `type` moves a limit handle, not the bar: the bars stay
 * put while it lasts and the handle follows the pointer.
 */
const movesLimitHandle = (type) =>
    type === 'offset' || type === 'time-start' || type === 'time-end';

/** Whether a drag of `type` shifts the whole bar. */
const shiftsWholeBar = (type) =>
    type === 'move' || type === 'offset' || type === 'time-both';

/** Presses on these only show their hover text. */
export const HOVER_ONLY = '.slack';

/** The drag shifts that show the part a drag of `type` moves `px` away. */
function edgeShifts(type, edge, px) {
    if (shiftsWholeBar(type)) return { start: px, end: px };
    return { [edge]: px };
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
    return entry.kind !== 'milestone' || shiftsWholeBar(type);
}

/**
 * The request for a drag to `position`, or null for a drag the entry does not
 * allow. `position` is the progress for `progress`, the offset of `dependencyKey`
 * (an `offset` edit without its offset) for `offset`, the snapped new end for
 * `resize-right` and `time-end`, and the snapped new start otherwise.
 */
export function dragEdit(type, entry, position, dependencyKey) {
    if (!canDrag(type, entry)) return null;
    const { id } = entry;
    if (type === 'offset')
        return { type, ...dependencyKey, id, offset: position };
    if (type === 'progress') return { type, id, progress: position };
    if (TIME_EDGE[type])
        return { type: 'time', id, edge: TIME_EDGE[type], instant: position };
    if (type === 'move') return { type: 'move', id, from: position };
    if (type === 'resize-left') return { type: 'resize', id, from: position };
    return { type: 'resize', id, end: position };
}

/** Where `edit` puts what a drag moves, comparable to the drag's start. */
function editPosition(edit) {
    return edit.progress ?? edit.from ?? edit.end ?? edit.instant;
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

/** The refusal of a step the preview gives no cause for. */
const CAUSELESS = { cause: { instant: null, limit: null } };

/**
 * The stepping of a drag of `type` on `entry` from the snapped `start`:
 * `accepted` is the last step checked fine, with its edit and preview (none
 * at the start), `target` the pointer's snapped position, `refusal` that of
 * the step past `accepted`, while it stands. An offset drag steps the edge that
 * the dependency of `dependencyKey` (an `offset` edit without its offset) limits.
 */
export function dragSteps(type, entry, start, dependencyKey = null) {
    return {
        type,
        entry,
        start,
        dependencyKey,
        accepted: { position: start, edit: null, preview: null },
        target: start,
        refusal: null,
    };
}

/** Points `steps` at `target`; a new target lifts the refusal. */
export function aim(steps, target) {
    if (samePosition(target, steps.target)) return;
    steps.target = target;
    steps.refusal = null;
}

/** One `core.step` from `from` toward `target`, not past it. */
function nextStep(core, from, target, dependencyKey) {
    const direction = Temporal.Instant.compare(target, from);
    const next = core.step(from, direction, dependencyKey);
    return Temporal.Instant.compare(next, target) === direction ? target : next;
}

/** The edit of a step to `position`; an offset drag asks the core for the offset there. */
function stepEdit({ type, entry, dependencyKey }, core, position) {
    if (type !== 'offset') return dragEdit(type, entry, position);
    return dragEdit(
        type,
        entry,
        core.offsetAt(dependencyKey, position),
        dependencyKey,
    );
}

/**
 * Whether the accepted step's preview puts the dragged edge where the step
 * asked; an offset edit is not refused when it leaves the edge elsewhere.
 */
function edgeLanded({ id, edge, accepted }) {
    if (!accepted.preview) return true;
    const scheduled = accepted.preview.entries.get(id)?.scheduled;
    if (!scheduled) return false;
    const landed = edge === 'start' ? scheduled[0].start : scheduled.at(-1).end;
    return landed.equals(accepted.position);
}

/** The step to `position` and its refusal, null when the preview takes it. */
function checkStep(steps, core, position) {
    if (samePosition(position, steps.start))
        return { step: { position, edit: null, preview: null }, refusal: null };
    const { type } = steps;
    const preview = core.preview(stepEdit(steps, core, position));
    const refused =
        !preview.granted ||
        preview.refusal ||
        atMinLength(type, editPosition(preview.edit), position);
    const refusal = refused ? (preview.refusal ?? CAUSELESS) : null;
    return { step: { position, edit: preview.edit, preview }, refusal };
}

/**
 * Checks the steps from `accepted` toward `target` with `core.preview`, each
 * in turn (whether a step is refused is not monotone in the distance),
 * until the target, a refused step, or `endMs` on the `now` clock after at
 * least one check.
 * @returns whether steps are left to check
 */
export function stepToward(
    steps,
    core,
    endMs = Infinity,
    now = () => performance.now(),
) {
    let checked = 0;
    while (
        !steps.refusal &&
        !samePosition(steps.accepted.position, steps.target)
    ) {
        if (checked++ > 0 && now() >= endMs) return true;
        const position = nextStep(
            core,
            steps.accepted.position,
            steps.target,
            steps.dependencyKey,
        );
        const { step, refusal } = checkStep(steps, core, position);
        if (refusal) steps.refusal = refusal;
        else steps.accepted = step;
    }
    return false;
}

/** The dependency key of an offset handle: an `offset` edit without its offset. */
function offsetDependencyKey(id, handle) {
    const ref = handle.getAttribute('data-ref');
    const dot = ref.lastIndexOf('.');
    return {
        id,
        edge: handle.getAttribute('data-side'),
        list: handle.getAttribute('data-list'),
        ref: { id: ref.slice(0, dot), edge: ref.slice(dot + 1) },
        side: handle.getAttribute('data-dependency-side'),
    };
}

/**
 * The drag type a press on `element` starts; with the limit modifier
 * (`limit`, Shift) a bar handle writes a time limit instead.
 */
function dragType(element, limit) {
    if (element.classList.contains('time'))
        return element.classList.contains('start') ? 'time-start' : 'time-end';
    if (element.classList.contains('offset')) return 'offset';
    if (element.classList.contains('progress')) return 'progress';
    if (element.classList.contains('left'))
        return limit ? 'time-start' : 'resize-left';
    if (element.classList.contains('right'))
        return limit ? 'time-end' : 'resize-right';
    return limit ? 'time-both' : 'move';
}

/**
 * Turns presses on bars and handles into edits: steps toward the pointer's
 * snapped position with `core.preview`, within `STEP_BUDGET_MS` per frame,
 * and ends in one `core.request` of the last accepted step.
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
        this._frame = null;
    }

    get active() {
        return this._state !== null;
    }

    /** @param {SVGElement} svg */
    bind(svg) {
        $.on(svg, 'mousedown', '.bar-wrapper, .handle', (e, element) => {
            if (e.target.closest(HOVER_ONLY)) return;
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
        // Offset handles lie on their arrows, outside the bars.
        const id =
            $.closest('.bar-wrapper', element)?.getAttribute('data-id') ??
            element.getAttribute('data-id');
        const bar = id && bars.get(id);
        if (!bar) return;

        const type = dragType(element, e.shiftKey);
        const writesDates = type === 'move' || type in TIME_EDGE;
        if (writesDates && (options.readonly || options.readonly_dates)) return;
        if (!canDrag(type, bar.entry)) return;
        if (element.classList.contains('handle') && type !== 'progress')
            element.classList.add('visible');

        this.chart.hidePopup();

        const { scheduled } = bar.entry;
        const dependencyKey =
            type === 'offset' ? offsetDependencyKey(id, element) : null;
        // An offset drag moves the edge the dependency limits.
        const edge = dependencyKey?.edge ?? DRAGGED_EDGE[type];
        const feel = this.chart.dragFeel();
        const limitHandle = element.matches('.time, .offset') ? element : null;
        const handleX = limitHandle
            ? Number(limitHandle.getAttribute('x')) +
              Number(limitHandle.getAttribute('width')) / 2
            : null;
        // Grabbed mid-motion, the drag goes on from where the bar is shown;
        // a time handle from where it is drawn, an offset handle from its
        // bound.
        const startX = limitHandle
            ? Number(limitHandle.dataset.boundX ?? handleX)
            : bars.shownEdges(id)[edge];
        if (feel.snap === 'magnetic') bars.hold(id);
        else bars.drop(id);
        // Read like the pointer's positions, so a return to the grab point
        // matches even for a bar off the snap steps.
        const start = this._positionAt({ type, scheduled }, startX);
        document.addEventListener('mousemove', this._onMove);
        this._state = {
            ...dragSteps(type, bar.entry, start, dependencyKey),
            id,
            edge,
            scheduled,
            feel,
            limitHandle,
            arrow:
                type === 'offset'
                    ? this.chart.arrows.withHandle(element)
                    : null,
            // The handle's x from the instant it stands for.
            handleShift: limitHandle ? handleX - startX : 0,
            pointerX: this._chartX(e.clientX),
            // The progress handle's range is narrower than the progress fill's.
            fillPerPointerPx:
                type === 'progress' ? bars.progressHandleScale(id) : 1,
            startX,
            x: startX,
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

    /** Aims the drag at the pointer's snapped position. @private */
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

        state.x = state.startX + dx * state.fillPerPointerPx;
        const position = this._positionAt(state, state.x);
        if (!samePosition(position, state.target)) {
            aim(state, position);
            if (state.type === 'progress') this._previewProgress(state);
            // Checks at once in an idle frame, else in the pending one.
            else if (!this._frame) this._checkSteps(state);
        }
        this._showDragged(state);
        this._autoScroll.follow(clientX);
    }

    /** Checks one frame's steps, shows them and asks for a frame for the rest. @private */
    _checkSteps(state) {
        const { core, bars } = this.chart;
        const left = stepToward(
            state,
            core,
            performance.now() + STEP_BUDGET_MS,
        );
        bars.showPreview(
            movesLimitHandle(state.type) ? null : state.accepted.preview,
            state.id,
            state.refusal?.cause,
        );
        this._frame = left
            ? requestAnimationFrame(() => {
                  this._frame = null;
                  this._checkSteps(state);
                  this._showDragged(state);
              })
            : null;
    }

    /** Progress drags preview the pointer's position unchecked. @private */
    _previewProgress(state) {
        const { core, bars } = this.chart;
        if (samePosition(state.target, state.start)) {
            state.accepted = {
                position: state.start,
                edit: null,
                preview: null,
            };
            bars.showPreview(null, state.id);
            return;
        }
        const preview = core.preview(
            dragEdit(state.type, state.entry, state.target),
        );
        state.refusal = preview.granted ? null : (preview.refusal ?? CAUSELESS);
        state.accepted = {
            position: state.target,
            edit: preview.granted ? preview.edit : null,
            preview: preview.granted ? preview : null,
        };
        bars.showPreview(state.accepted.preview, state.id);
    }

    /**
     * Shows the dragged part at the magnetic map of `x`, off where the
     * snapped preview draws it; an offset or time drag's bar stays where
     * the preview draws it while the written limit does not set its edge.
     * @private
     */
    _showDragged(state) {
        const { bars } = this.chart;
        const { x } = state;
        if (state.limitHandle) {
            const width = Number(state.limitHandle.getAttribute('width'));
            state.limitHandle.setAttribute(
                'x',
                x + state.handleShift - width / 2,
            );
            state.arrow?.showBoundAt(
                x,
                this.chart.core.offsetAt(state.dependencyKey, state.target),
            );
            return;
        }
        const rest = bars.restEdges(state.id);
        if (state.feel.snap !== 'magnetic' || !rest) return;
        const writesLimit = state.type === 'offset' || state.type in TIME_EDGE;
        if (writesLimit && !edgeLanded(state)) {
            bars.setDragShift(state.id, {});
            return;
        }
        // The progress end stops at the bar's edges, short of the pointer.
        const pastBarEnds =
            state.type === 'progress' && (x < rest.start || x > rest.end);
        const px = dragShiftPx({
            x: pastBarEnds ? x : this._magneticX(state, x),
            drawnX: rest[state.edge],
            clamped: Boolean(state.refusal) || pastBarEnds,
            rubber: state.feel.rubber,
        });
        bars.setDragShift(state.id, edgeShifts(state.type, state.edge, px));
    }

    /**
     * The magnetic map of `x` around the nearest snap point. The progress
     * step is measured in available time, so an offset does not stretch it.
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
        const snapX = viewport.dateToX(state.target);
        if (!step.at?.equals(state.target)) {
            step.at = state.target;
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

    /**
     * Ends the drag: checks the steps left at once, then requests the
     * accepted edit, none at the start.
     * @private
     */
    _end() {
        const state = this._state;
        if (!state) return;
        this._state = null;
        cancelAnimationFrame(this._frame);
        this._frame = null;
        if (state.type !== 'progress') stepToward(state, this.chart.core);
        this._autoScroll.stop();
        document.removeEventListener('mousemove', this._onMove);

        this.chart.$container
            .querySelector('.visible')
            ?.classList.remove('visible');

        const { bars } = this.chart;
        // As instants: a granted request may render anew at another origin.
        const shownAt =
            state.feel.snap === 'magnetic' &&
            !state.limitHandle &&
            this._edgesAt(bars.shownEdges(state.id));
        const { edit } = state.accepted;
        const result = edit && this.chart.core.request(edit);
        // Granted changes are already redrawn through the change event.
        bars.endPreview(result?.changed ?? []);
        if (state.limitHandle && !result?.granted) {
            state.arrow?.showBoundAt(null);
            bars.get(state.id)?.updateHandlePosition();
        }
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
