import { createSVG } from './svg_utils';
import Bar, { LABEL_GAP } from './bar';
import { describeLimit, scheduledEnd, scheduledStart } from '../core/index.js';
import { entryNames, lateLimitEdge } from './slack.js';
import { Motion } from './motion.js';

/**
 * Bars - Collection manager for Bar objects
 *
 * Draws and finds bars, and draws drag previews and cause links.
 */
/** The time a one-edge `time` edit writes, drawn like a drag stop. */
function writtenTime(edit) {
    if (edit?.type !== 'time' || edit.edge === 'both') return null;
    return { instant: edit.instant, limit: edit.instant, written: true };
}

export default class Bars {
    /**
     * @param {Chart} chart - The owning chart
     */
    constructor(chart) {
        this.chart = chart;
        this.core = chart.core;
        this._bars = [];
        this._byEntryId = new Map();
        this.motion = new Motion(chart);

        this._layer = null;

        // Ids of the bars drawn from the current preview.
        this._previewed = new Set();
        // Shown edges of the previewed bars that a refresh redrew, as they were.
        this._shownEdges = new Map();
        this._draggedId = null;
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
        for (const id of this._previewed) {
            const bar = this.get(id);
            if (bar) this._shownEdges.set(id, bar.shownEdges());
        }
        const shifted = this.motion.cancel();
        for (const id of new Set([...ids, ...shifted])) {
            const bar = this.get(id);
            const entry = this.core.state.entry(id);
            if (!bar) continue;
            if (!entry) {
                bar.drawShown();
                continue;
            }
            bar.showPreview(null);
        }
    }

    /** Shows the bar of `id` at `shifts` from its rest edges, as in `Bar#showDragShift`. */
    setDragShift(id, shifts) {
        this.motion.set(id, shifts);
    }

    /** The start and end edges and the progress end of the bar of `id` at rest, as in `Bar#restEdges`. */
    restEdges(id) {
        return this.get(id)?.restEdges();
    }

    /** The start and end edges and the progress end of the bar of `id` as shown, as in `Bar#shownEdges`. */
    shownEdges(id) {
        return this.get(id)?.shownEdges();
    }

    /** As `Bar#progressHandleScale` for the bar of `id`. */
    progressHandleScale(id) {
        return this.get(id)?.progressHandleScale() ?? 1;
    }

    /** Stops the motion of the bar of `id` and holds it where it is shown. */
    hold(id) {
        const bar = this.get(id);
        if (bar) this.motion.set(id, bar.dragShift);
    }

    /** Stops the motion of the bar of `id` and draws it at rest. */
    drop(id) {
        this.motion.set(id, {});
    }

    /** Springs the bar of `id` from the `shown` edges onto its rest edges. */
    settle(id, shown) {
        const bar = this.get(id);
        if (!bar) return;
        this.motion.set(id, bar.dragShiftsTo(shown));
        this.motion.release(id);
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
        this.motion.cancel();
        this._bars = [];
        this._byEntryId.clear();
        this._previewed.clear();
        this._shownEdges.clear();
        this._draggedId = null;
        this._$dragCause?.remove();
        this._$dragCause = null;
        this.hideCause();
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
    // PREVIEW AND CAUSE
    // =========================================================================

    /**
     * Draws the previewed entries and `cause`, of the step that stops the
     * drag, in the row of the dragged entry `draggedId`; bars no longer in
     * the preview return to the State. `null` returns every bar. Bars other
     * than the dragged one glide from where they were shown.
     */
    showPreview(preview, draggedId, cause = null) {
        this._showPreview(
            preview,
            draggedId,
            this.chart.dragFeel().glide,
            cause,
        );
    }

    _showPreview(preview, draggedId, glide, cause = null) {
        if (draggedId) this._draggedId = draggedId;
        const values = new Map(preview?.entries);
        if (preview?.edit.type === 'progress') {
            const { id, progress } = preview.edit;
            values.set(id, { ...values.get(id), progress });
        }
        // A time edit moves the window with the bar: its slack is not the State's.
        const hideSlack = preview?.edit.type === 'time';
        for (const id of this._previewed) {
            if (!values.has(id)) this._showBarPreview(id, null, glide);
        }
        for (const [id, entryValues] of values) {
            this._showBarPreview(id, entryValues, glide, hideSlack);
        }
        this._previewed = new Set(values.keys());
        this._drawDragCause(
            cause ?? writtenTime(preview?.edit),
            this.get(draggedId),
        );
    }

    /**
     * Ends a preview; bars of the `redrawn` ids already show the State, and
     * glide from where the preview last drew them.
     */
    endPreview(redrawn) {
        const { glide } = this.chart.dragFeel();
        for (const id of redrawn) {
            this._previewed.delete(id);
            const bar = this.get(id);
            const shown = this._shownEdges.get(id);
            if (glide && bar && shown) this._glideFrom(bar, shown);
        }
        this._showPreview(null, null, glide);
        this._shownEdges.clear();
        this._draggedId = null;
    }

    _showBarPreview(id, values, glide, hideSlack = false) {
        const bar = this.get(id);
        if (!bar) return;
        const rest = bar.restEdges();
        const shown = bar.shownEdges();
        bar.showPreview(values, hideSlack);
        if (!values) this._shownEdges.delete(id);
        const now = bar.restEdges();
        if (glide && (now.start !== rest.start || now.end !== rest.end))
            this._glideFrom(bar, shown);
    }

    /** Glides `bar` from the `shown` edges to its rest, if they differ. */
    _glideFrom(bar, shown) {
        const rest = bar.restEdges();
        if (
            bar.entry.id === this._draggedId ||
            (shown.start === rest.start && shown.end === rest.end)
        )
            return;
        this.motion.glide(bar.entry.id, {
            start: shown.start - rest.start,
            end: shown.end - rest.end,
        });
    }

    /**
     * The line at the limit that stops the drag, or at the time a time drag
     * writes, in the dragged bar's row, labelled with the limit by entry
     * names and linked to the anchored edge; none for a cause without its
     * instant or limit.
     * @private
     */
    _drawDragCause(cause, bar) {
        this._$dragCause?.remove();
        this._$dragCause = null;
        this.hideCause();
        if (!cause?.limit || !cause.instant || !bar) return;
        const x = this.chart.viewport.dateToX(cause.instant);
        const edge = lateLimitEdge(cause);
        if (edge) this.showCause(bar, x, edge);
        const y = bar.getY();
        const reach = this.chart.options.padding / 2;
        this._$dragCause = createSVG('g', { append_to: this._layer });
        const written = cause.written ? ' written' : '';
        createSVG('line', {
            x1: x,
            x2: x,
            y1: y - reach,
            y2: y + bar.getHeight() + reach,
            class: `drag-limit${written}`,
            append_to: this._$dragCause,
        });
        createSVG('text', {
            x: x + LABEL_GAP,
            y: y - LABEL_GAP,
            class: `drag-limit-label${written}`,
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
     */
    showCause(bar, x, { id, edge }) {
        this.hideCause();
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

    hideCause() {
        this._$cause?.remove();
        this._$cause = null;
        this._causeBar?.group.classList.remove('cause');
        this._causeBar = null;
    }
}
