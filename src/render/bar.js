import { createSVG, animateSVG } from './svg_utils';
import {
    missedLatestOf,
    overdueEffortOf,
    plannedSpan,
    scheduledEnd,
    scheduledStart,
    shiftInAvailableTime,
    slackOf,
} from '../core/index.js';
import {
    offsetBars,
    offsetEnds,
    offsetHint,
    offsetLabel,
    outsideShape,
} from './offsets.js';
import { progressEnd } from './progress.js';
import { shadeRects } from './shades.js';
import {
    entryNames,
    isCritical,
    lateLimitLabel,
    lateHint,
    lateLabel,
    lateOf,
    overdueEffortHint,
    overdueEffortLabel,
    slackHint,
    slackLabel,
    slackLines,
} from './slack.js';

const GROUP_BAR_HEIGHT_RATIO = 0.3;
const SLACK_TICK_HALF_HEIGHT = 4;
const LATE_LIMIT_REACH = 8;
// Vertical space between the bar's edge and an offset bar's, each side.
const OFFSET_BAR_WAIST = 2;
const HANDLE_WIDTH = 3;
// Least px from the shape's edge to the centre of an offset handle outside it;
// a zero offset's handle sits there.
export const ZERO_OFFSET_HANDLE_DISTANCE = 10;
// Px between neighbouring offset handles on one side.
const OFFSET_HANDLE_SPACING = 4;
const PROGRESS_HANDLE_RADIUS = 4.5;
// Px from a bar edge to the progress handle's centre at 0 % or 100 %, so
// the handle stays 1 px clear of the resize handle centred on that edge; a
// bar narrower than two insets hides it.
export const PROGRESS_HANDLE_INSET =
    HANDLE_WIDTH / 2 + PROGRESS_HANDLE_RADIUS + 1;
export const LABEL_GAP = 3;

/**
 * Swaps the classes `previous` for those in the space-separated `next`.
 * @returns {string[]} the classes added, to pass as `previous` next time
 */
export function replaceClasses(classList, previous, next) {
    const added = next ? next.split(/\s+/).filter(Boolean) : [];
    classList.remove(...previous);
    classList.add(...added);
    return added;
}

/**
 * Box around the shape drawn for `rect`: a milestone's square is drawn
 * rotated, so its diamond reaches the half diagonal from the centre.
 */
export function shapeBox(kind, { x, y, width, height }) {
    if (kind !== 'milestone') return { x, y, width, height };
    const halfDiagonal = (width * Math.SQRT2) / 2;
    const centerX = x + width / 2;
    const centerY = y + height / 2;
    return {
        x: centerX - halfDiagonal,
        y: centerY - halfDiagonal,
        width: 2 * halfDiagonal,
        height: 2 * halfDiagonal,
    };
}

// SVG ids must be unique per document and free of whitespace, unlike entry ids.
let nextThumbnailId = 0;

/**
 * Bar - Visual representation of an entry in the Gantt chart
 *
 * Pure visual layer - all positioning via Viewport, no temporal arithmetic.
 * Bar never modifies entries; Bars sends the edits to the core.
 */
export default class Bar {
    /**
     * @param {Chart} chart - The owning chart
     * @param {Object} entry - The core entry this bar draws
     * @param {number} row - Position of the entry in the state
     */
    constructor(chart, entry, row) {
        this.chart = chart;
        this.entry = entry;
        this.row = row;
        this.arrows = [];
        this.dragShift = { start: 0, end: 0, progress: 0 };
        // While a preview is shown: slack is the State's, so it is not drawn.
        this.slackHidden = false;

        this.prepareHelpers();
        this.prepareWrappers();
        this.refresh();
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Setup
    // ─────────────────────────────────────────────────────────────────────────

    prepareHelpers() {
        // SVG element utility methods (attached once to prototype)
        if (!SVGElement.prototype.getX) {
            SVGElement.prototype.getX = function () {
                return +this.getAttribute('x');
            };
            SVGElement.prototype.getY = function () {
                return +this.getAttribute('y');
            };
            SVGElement.prototype.getWidth = function () {
                return +this.getAttribute('width');
            };
            SVGElement.prototype.getHeight = function () {
                return +this.getAttribute('height');
            };
            SVGElement.prototype.getEndX = function () {
                return this.getX() + this.getWidth();
            };
        }
    }

    prepareWrappers() {
        this.group = createSVG('g', {
            class: 'bar-wrapper',
            'data-id': this.entry.id,
        });
        this.customClasses = [];
        this.bar_group = createSVG('g', {
            class: 'bar-group',
            append_to: this.group,
        });
        this.handle_group = createSVG('g', {
            class: 'handle-group',
            append_to: this.group,
        });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Rendering
    // ─────────────────────────────────────────────────────────────────────────

    refresh() {
        this.bar_group.innerHTML = '';
        this.handle_group.innerHTML = '';
        this.$date_highlight?.remove();
        this.$bar_progress = null;
        this.$group_caps = null;
        this.$offsetBars = null;
        this.$offsetHandles = null;

        this.customClasses = replaceClasses(
            this.group.classList,
            this.customClasses,
            this.entry.display.custom_class,
        );

        this.draw();
    }

    draw() {
        this.drawBar();
        if (this.entry.kind === 'task') this.drawProgressBar();
        this.drawDateHighlight();
        this.drawUnavailable();
        this.drawOffsetBars();
        this.drawScheduleMarks();
        this.drawLabel();
        this.drawResizeHandles();

        if (this.entry.display.thumbnail) {
            this.drawThumbnail();
        }
    }

    drawBar() {
        const { kind } = this.entry;
        const { x, y, width, height } = this.barRect();
        const cornerRadius =
            kind === 'task' ? this.chart.options.bar_corner_radius : 0;
        const kindClass = { milestone: ' milestone', group: ' group-bar' };

        this.$bar = createSVG('rect', {
            x,
            y,
            width,
            height,
            rx: cornerRadius,
            ry: cornerRadius,
            class: 'bar' + (kindClass[kind] ?? ''),
            append_to: this.bar_group,
        });
        if (kind === 'group') this.drawGroupCaps();

        if (this.entry.display.color) {
            this.$bar.style.fill = this.entry.display.color;
        }

        if (this.entry.display.invalid) {
            this.$bar.classList.add('bar-invalid');
        }

        if (kind !== 'milestone') animateSVG(this.$bar, 'width', 0, width);
    }

    /** The bar's rect at rest: a milestone's is the square drawn rotated into a diamond. */
    barRect() {
        const x = this.getX();
        const y = this.getY();
        const width = this.getWidth();
        const height = this.getHeight();
        if (this.entry.kind === 'milestone') {
            const side = height / Math.SQRT2;
            return {
                x: x - side / 2,
                y: y + (height - side) / 2,
                width: side,
                height: side,
            };
        }
        if (this.entry.kind === 'group')
            return { x, y, width, height: height * GROUP_BAR_HEIGHT_RATIO };
        return { x, y, width, height };
    }

    /** Box around the drawn shape where it is now. */
    shape() {
        const bar = this.$bar;
        return shapeBox(this.entry.kind, {
            x: bar.getX(),
            y: bar.getY(),
            width: bar.getWidth(),
            height: bar.getHeight(),
        });
    }

    drawGroupCaps() {
        const { color } = this.entry.display;
        this.$group_caps = ['left', 'right'].map((side) => {
            const cap = createSVG('path', {
                class: 'group-bar-cap ' + side,
                append_to: this.bar_group,
            });
            if (color) cap.style.fill = color;
            return cap;
        });
        this.updateGroupCaps();
    }

    updateGroupCaps() {
        const [left, right] = this.$group_caps;
        const y = this.$bar.getY();
        const depth = this.getHeight() / 2;
        const capWidth = Math.min(depth / 2, this.$bar.getWidth() / 2);
        const cap = (x, dx) => `M ${x} ${y} h ${dx} L ${x} ${y + depth} Z`;
        left.setAttribute('d', cap(this.$bar.getX(), capWidth));
        right.setAttribute('d', cap(this.$bar.getEndX(), -capWidth));
    }

    drawProgressBar() {
        if (this.entry.display.invalid) return;

        const x = this.getX();
        const y = this.getY();
        const height = this.getHeight();
        const cornerRadius = this.chart.options.bar_corner_radius;
        const progressWidth = this.getProgressWidth();

        // Safari needs different corner radius
        let r = cornerRadius;
        if (!/^((?!chrome|android).)*safari/i.test(navigator.userAgent)) {
            r = cornerRadius + 2;
        }

        this.$bar_progress = createSVG('rect', {
            x,
            y,
            width: progressWidth,
            height,
            rx: r,
            ry: r,
            class: 'bar-progress',
            append_to: this.bar_group,
        });

        if (this.entry.display.color_progress) {
            this.$bar_progress.style.fill = this.entry.display.color_progress;
        }

        animateSVG(this.$bar_progress, 'width', 0, progressWidth);
    }

    drawDateHighlight() {
        if (this.entry.display.invalid) return;
        this.$date_highlight = this.chart.createElement({
            classes: 'date-range-highlight hide',
            width: this.getWidth(),
            left: this.getX(),
        });
        this.chart.$dateLabelsMinor.prepend(this.$date_highlight);
    }

    /** Shows or hides the bar's span in the date labels. */
    showDateHighlight(shown) {
        this.$date_highlight?.classList.toggle('hide', !shown);
    }

    /** Shades the unavailable time between ScheduledSlots inside the bar. */
    drawUnavailable() {
        if (this.entry.display.invalid) return;
        if (!this.$unavailable?.isConnected) {
            this.$unavailable = createSVG('g', {
                class: 'bar-unavailables',
                append_to: this.bar_group,
            });
        }
        this.$unavailable.replaceChildren();
        const y = this.getY();
        const height = this.getHeight();
        for (const { x, width } of shadeRects(
            this.unavailableIntervals(),
            (instant) => this.chart.viewport.dateToX(instant),
        )) {
            createSVG('rect', {
                x,
                y,
                width,
                height,
                class: 'bar-unavailable',
                append_to: this.$unavailable,
            });
        }
    }

    /**
     * Draws each offset of the entry as a faint bar beside the edge it limits,
     * outside the bar's shape, in a group per bar that follows that edge's
     * drag shift, with a `.handle.offset` at its middle; a zero offset draws no
     * bar, only its handle outside the edge.
     */
    drawOffsetBars() {
        const { entry } = this;
        this.offsetBarGroups = [];
        this.offsets = [];
        this.$offsetHandles?.replaceChildren();
        if (entry.display.invalid) return;
        const { state } = this.chart.core;
        const { timeZone } = this.chart;
        const nameOf = entryNames(state);
        const toX = (instant) => this.chart.viewport.dateToX(instant);
        const { y, height } = this.barRect();
        const shape = shapeBox(entry.kind, this.barRect());
        const cornerRadius = this.$bar.getAttribute('rx');
        if (!this.$offsetBars?.isConnected) {
            this.$offsetBars = createSVG('g', {
                class: 'offset-bars',
                append_to: this.bar_group,
            });
        }
        this.$offsetBars.replaceChildren();
        this.offsets = offsetBars(entry, state, toX);
        const handlesOnSide = { start: 0, end: 0 };
        for (const offset of this.offsets) {
            const { side, limit } = offset;
            const { x1, x2 } = outsideShape(offset, shape);
            const hint = offsetHint(
                entry,
                side,
                offset.list,
                limit,
                timeZone,
                nameOf,
            );
            const handle = this.drawOffsetHandle(
                offset,
                x1,
                x2,
                hint,
                handlesOnSide[side]++,
            );
            if (x2 <= x1) {
                this.offsetBarGroups.push({ side, group: null, handle });
                continue;
            }
            const group = createSVG('g', {
                class: 'offset-bar-group',
                'data-side': side,
                append_to: this.$offsetBars,
            });
            createSVG('title', { append_to: group }).textContent = hint;
            const rect = createSVG('rect', {
                x: x1,
                y: y + OFFSET_BAR_WAIST,
                width: x2 - x1,
                height: height - 2 * OFFSET_BAR_WAIST,
                rx: cornerRadius,
                ry: cornerRadius,
                class: 'offset-bar',
                append_to: group,
            });
            if (entry.display.color) rect.style.fill = entry.display.color;
            const label = createSVG('text', {
                x: (x1 + x2) / 2,
                y: y + height / 2,
                class: 'offset-label',
                append_to: group,
            });
            label.textContent = offsetLabel(limit);
            if (label.getBBox().width > x2 - x1) label.remove();
            this.offsetBarGroups.push({ side, group, handle });
        }
    }

    /**
     * The `.handle.offset` of an offset drawn over `[x1, x2]`, naming its dependency
     * for an `offset` edit: at the middle of the offset bar, but at least
     * `ZERO_OFFSET_HANDLE_DISTANCE` px outside the shape, so it never covers
     * the bar or its resize handle, and a handle further out for each
     * earlier one on the same side (`rank`), so short offsets' handles do not
     * cover each other; none while dates are read-only.
     */
    drawOffsetHandle({ side, list, limit }, x1, x2, hint, rank) {
        const { options } = this.chart;
        if (options.readonly || options.readonly_dates) return null;
        if (!this.$offsetHandles?.isConnected) {
            this.$offsetHandles = createSVG('g', {
                class: 'offset-handles',
                append_to: this.handle_group,
            });
        }
        const middle = (x1 + x2) / 2;
        const distance =
            ZERO_OFFSET_HANDLE_DISTANCE +
            rank * (HANDLE_WIDTH + OFFSET_HANDLE_SPACING);
        const x =
            side === 'start'
                ? Math.min(middle, x2 - distance)
                : Math.max(middle, x1 + distance);
        const handle = createSVG('rect', {
            ...this.handleRect(x),
            class: 'handle offset',
            'data-side': side,
            'data-list': list,
            'data-ref': `${limit.ref}.${limit.edge}`,
            'data-dependency-side': limit.side,
            append_to: this.$offsetHandles,
        });
        createSVG('title', { append_to: handle }).textContent = hint;
        return handle;
    }

    /**
     * The rect of a resize or offset handle: a vertical line centred on `x`,
     * as tall as the drawn shape (the diamond for a milestone).
     */
    handleRect(x) {
        const { y, height } = shapeBox(this.entry.kind, this.barRect());
        return {
            x: x - HANDLE_WIDTH / 2,
            y,
            width: HANDLE_WIDTH,
            height,
            rx: 2,
            ry: 2,
        };
    }

    /** Moves each offset bar and its handle with the drag shift of the edge it limits. */
    updateOffsetBars() {
        for (const { side, group, handle } of this.offsetBarGroups ?? []) {
            const transform = `translate(${this.dragShift[side]} 0)`;
            group?.setAttribute('transform', transform);
            handle?.setAttribute('transform', transform);
        }
    }

    /**
     * Slack lines at the bar's rest edges, behind the bar, the late
     * shade and the `critical` class. `missedLatest` is the entry's
     * `missedLatestOf`, the preview's while one is shown.
     */
    drawScheduleMarks(
        missedLatest = missedLatestOf(this.chart.core.state, this.entry),
    ) {
        const { entry } = this;
        const { state } = this.chart.core;
        const slack = slackOf(state, entry);
        this.late = entry.display.invalid ? null : lateOf(entry, missedLatest);
        this.$marks?.remove();
        this.$late?.remove();
        this.$late = null;
        this.$overdue?.remove();
        this.$overdue = null;
        this.$marks = createSVG('g', { class: 'schedule-marks' });
        this.bar_group.prepend(this.$marks);
        this.group.classList.toggle(
            'critical',
            !entry.display.invalid && isCritical(slack?.after),
        );
        if (entry.display.invalid) return;

        if (!this.slackHidden) this.drawSlack(slack);
        else this.slackGroups = [];
        this.drawLate(this.late);
        this.drawOverdueEffort();
    }

    /** Draws a group per slack line, following the drag shift of its side. */
    drawSlack(slack) {
        const { state } = this.chart.core;
        const toX = (instant) => this.chart.viewport.dateToX(instant);
        const shift = (instant, duration, direction) =>
            shiftInAvailableTime(
                state,
                this.entry,
                instant,
                duration,
                direction,
            );
        const lines = slackLines(
            this.entry,
            slack,
            offsetEnds(offsetBars(this.entry, state, toX)),
            toX,
            shift,
        );
        const y = this.getY() + this.getHeight() - 1;
        this.slackGroups = [];
        for (const [side, { x1, x2 }] of Object.entries(lines)) {
            const group = createSVG('g', {
                class: `slack ${side}`,
                append_to: this.$marks,
            });
            createSVG('title', { append_to: group }).textContent = slackHint(
                this.entry,
                slack,
            );
            const [outer, inner] = side === 'before' ? [x1, x2] : [x2, x1];
            createSVG('line', {
                x1,
                x2,
                y1: y,
                y2: y,
                class: 'slack-line',
                append_to: group,
            });
            createSVG('line', {
                x1: outer,
                x2: outer,
                y1: y - SLACK_TICK_HALF_HEIGHT,
                y2: y + SLACK_TICK_HALF_HEIGHT,
                class: 'slack-tick',
                append_to: group,
            });
            const label = createSVG('text', {
                x: (inner + outer) / 2,
                y: y - SLACK_TICK_HALF_HEIGHT,
                class: 'slack-label',
                append_to: group,
            });
            label.textContent = slackLabel(slack[side]);
            if (label.getBBox().width > x2 - x1) label.remove();
            this.slackGroups.push({
                side: side === 'before' ? 'start' : 'end',
                group,
            });
        }
    }

    /** Moves each slack line with the drag shift of its side. */
    updateSlack() {
        for (const { side, group } of this.slackGroups ?? []) {
            group.setAttribute(
                'transform',
                `translate(${this.dragShift[side]} 0)`,
            );
        }
    }

    /**
     * Shades the bar from its latest end to its end, the time it is late.
     * The line stays put while the bar is dragged; the shade follows the end.
     */
    drawLate(late) {
        if (!late) return;
        const { state } = this.chart.core;
        const { from, cause } = late;
        const x = this.chart.viewport.dateToX(from);
        const { y, height } = this.barRect();
        this.$late = createSVG('g', { class: 'late' });
        (this.$bar_progress ?? this.$bar).after(this.$late);
        createSVG('rect', {
            x,
            y,
            width: 0,
            height,
            class: 'late-shade',
            append_to: this.$late,
        });
        createSVG('line', {
            x1: x,
            x2: x,
            y1: y - LATE_LIMIT_REACH,
            y2: y + height,
            class: 'late-limit',
            append_to: this.$late,
        });
        const { timeZone } = this.chart;
        const nameOf = entryNames(state);
        createSVG('title', { append_to: this.$late }).textContent = lateHint(
            this.entry,
            late,
            timeZone,
            nameOf,
        );
        const text = lateLabel(this.entry, late);
        if (text) {
            createSVG('text', {
                x: 0,
                y: y + height / 2,
                class: 'late-label',
                append_to: this.$late,
            }).textContent = text;
        }
        const limit = lateLimitLabel(cause, timeZone, nameOf);
        if (limit) {
            createSVG('text', {
                x: x + LABEL_GAP,
                y: y - LATE_LIMIT_REACH,
                class: 'late-limit-label',
                append_to: this.$late,
            }).textContent = limit;
        }
        this.updateLate();
    }

    /** Marks from the end of the done part to now, within the bar. */
    drawOverdueEffort() {
        const { entry } = this;
        if (
            entry.kind !== 'task' ||
            !progressEnd(entry.scheduled, entry.progress)
        )
            return;
        const { y, height } = this.barRect();
        this.$overdue = createSVG('g', { class: 'overdue-effort' });
        (this.$late ?? this.$bar_progress ?? this.$bar).after(this.$overdue);
        createSVG('title', { append_to: this.$overdue });
        createSVG('rect', {
            x: 0,
            y,
            width: 0,
            height,
            class: 'overdue-effort-shade',
            append_to: this.$overdue,
        });
        createSVG('text', {
            x: 0,
            y: y + height / 2,
            class: 'overdue-effort-label',
            append_to: this.$overdue,
        });
        this.updateOverdueEffort();
    }

    /** The shade's span: shown progress end to now, within the shown bar. */
    overdueSpan() {
        const { viewport, core } = this.chart;
        const { start, progress } = this.dragShift;
        const done = progressEnd(this.entry.scheduled, this.entry.progress);
        const x = viewport.dateToX(done) + start + progress;
        const endX = Math.min(
            viewport.dateToX(core.now()),
            this.$bar.getEndX(),
        );
        return { x, width: endX - x };
    }

    /** The overdue effort of the shown bar, which may run ahead of the entry. */
    shownOverdueEffort() {
        const { viewport, core } = this.chart;
        const { start, progress } = this.dragShift;
        const shownNow = viewport.xToDate(
            viewport.dateToX(core.now()) - start - progress,
        );
        return overdueEffortOf(core.state, this.entry, shownNow);
    }

    updateOverdueEffort() {
        if (!this.$overdue) return;
        const overdue = this.shownOverdueEffort();
        const { x, width: span } = this.overdueSpan();
        const width = overdue ? Math.max(0, span) : 0;
        const shade = this.$overdue.querySelector('.overdue-effort-shade');
        shade.setAttribute('x', x);
        shade.setAttribute('width', width);
        this.$overdue.setAttribute('display', width > 0 ? 'inline' : 'none');
        if (width === 0) return;
        this.$overdue.querySelector('title').textContent = overdueEffortHint(
            this.entry,
            overdue,
        );
        const label = this.$overdue.querySelector('.overdue-effort-label');
        label.textContent = overdueEffortLabel(overdue);
        label.setAttribute('x', x + width / 2);
        this.updateOverdueLabel();
    }

    /** Shows the label only where it fits the mark and clears the name. */
    updateOverdueLabel() {
        const label = this.$overdue?.querySelector('.overdue-effort-label');
        if (!label) return;
        const shade = this.$overdue.querySelector('.overdue-effort-shade');
        const from = shade.getX();
        const to = from + shade.getWidth();
        const half = label.getBBox().width / 2 + LABEL_GAP;
        const centre = (from + to) / 2;
        let fits = 2 * half <= to - from;
        const name = this.group.querySelector('.bar-label');
        if (fits && name && !name.classList.contains('big')) {
            const nameFrom = name.getX();
            const nameTo = nameFrom + name.getBBox().width;
            fits = centre + half < nameFrom || centre - half > nameTo;
        }
        // Not `display: none`: a display:none element has no box to measure.
        label.setAttribute('visibility', fits ? 'visible' : 'hidden');
    }

    updateLate() {
        const shade = this.$late?.querySelector('.late-shade');
        if (!shade) return;
        const box = this.shape();
        const endX =
            this.entry.kind === 'milestone'
                ? box.x + box.width / 2
                : box.x + box.width;
        const width = Math.max(0, endX - shade.getX());
        shade.setAttribute('width', width);
        const label = this.$late.querySelector('.late-label');
        if (!label) return;
        label.setAttribute('x', shade.getX() + width / 2);
        label.setAttribute(
            'display',
            label.getBBox().width + 2 * LABEL_GAP > width ? 'none' : 'inline',
        );
    }

    unavailableIntervals() {
        const { scheduled } = this.entry;
        return scheduled
            .slice(1)
            .map(({ start }, i) => ({ start: scheduled[i].end, end: start }))
            .filter(
                ({ start, end }) =>
                    start.epochNanoseconds < end.epochNanoseconds,
            );
    }

    drawLabel() {
        const x = this.getX();
        const y = this.getY();
        const width = this.getWidth();
        const height = this.getHeight();
        const imageSize = height - 5;

        let labelX = x + width / 2;
        if (this.entry.display.thumbnail) {
            labelX = x + imageSize + 5;
        }

        const label = createSVG('text', {
            x: labelX,
            y: y + height / 2,
            class: 'bar-label',
            append_to: this.bar_group,
        });
        label.textContent = this.entry.name;

        // Labels get BBox in the next tick
        requestAnimationFrame(() => this.updateLabelPosition());
    }

    drawThumbnail() {
        const x = this.getX();
        const y = this.getY();
        const height = this.getHeight();
        const imageSize = height - 5;
        const xOffset = 10;
        const yOffset = 2;
        const maskId = `thumbnail-mask-${nextThumbnailId}`;
        const clipId = `thumbnail-clip-${nextThumbnailId++}`;

        const defs = createSVG('defs', {
            append_to: this.bar_group,
        });

        createSVG('rect', {
            id: maskId,
            x: x + xOffset,
            y: y + yOffset,
            width: imageSize,
            height: imageSize,
            rx: '15',
            class: 'img_mask',
            append_to: defs,
        });

        const clipPath = createSVG('clipPath', {
            id: clipId,
            append_to: defs,
        });

        createSVG('use', {
            href: '#' + maskId,
            append_to: clipPath,
        });

        createSVG('image', {
            x: x + xOffset,
            y: y + yOffset,
            width: imageSize,
            height: imageSize,
            class: 'bar-img',
            href: this.entry.display.thumbnail,
            clipPath: clipId,
            append_to: this.bar_group,
        });
    }

    drawResizeHandles() {
        const { kind } = this.entry;
        if (this.entry.display.invalid || this.chart.options.readonly) return;
        if (kind === 'group') return;

        this.handles = [];

        if (!this.chart.options.readonly_dates && kind === 'task') {
            for (const [side, x] of [
                ['right', this.$bar.getEndX()],
                ['left', this.$bar.getX()],
            ]) {
                this.handles.push(
                    createSVG('rect', {
                        ...this.handleRect(x),
                        class: `handle ${side}`,
                        append_to: this.handle_group,
                    }),
                );
            }
        }

        if (!this.chart.options.readonly_progress && this.$bar_progress) {
            this.$handle_progress = createSVG('circle', {
                cy:
                    this.$bar_progress.getY() +
                    this.$bar_progress.getHeight() / 2,
                r: PROGRESS_HANDLE_RADIUS,
                class: 'handle progress',
                append_to: this.handle_group,
            });
            this.placeProgressHandle(this.$handle_progress);
            this.handles.push(this.$handle_progress);
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Position/Size (all via viewport)
    // ─────────────────────────────────────────────────────────────────────────

    getX() {
        return this.chart.viewport.dateToX(scheduledStart(this.entry));
    }

    getWidth() {
        const { viewport } = this.chart;
        return viewport.dateToX(scheduledEnd(this.entry)) - this.getX();
    }

    getY() {
        const headerHeight = this.chart.config.header_height;
        const padding = this.chart.options.padding;
        const barHeight = this.chart.options.bar_height;
        return headerHeight + padding / 2 + this.row * (barHeight + padding);
    }

    getHeight() {
        return this.chart.options.bar_height;
    }

    getProgressWidth() {
        const end = progressEnd(this.entry.scheduled, this.entry.progress);
        return end ? this.chart.viewport.dateToX(end) - this.getX() : 0;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Visual Updates (drag/resize preview, before the request)
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Draws the bar from its entry in the State with `values` over it, marks
     * included; `null` draws the entry as it is.
     */
    showPreview(values) {
        const entry = this.chart.core.state.entry(this.entry.id);
        const { missedLatest, ...entryValues } = values ?? {};
        this.entry = values ? { ...entry, ...entryValues } : entry;
        this.slackHidden = Boolean(values);
        this.reposition(missedLatest);
    }

    /**
     * Moves the drawn bar to its entry's ScheduledSlots, progress and slack.
     * @param missedLatest as in `drawScheduleMarks`
     */
    reposition(missedLatest) {
        this.drawOffsetBars();
        this.drawScheduleMarks(missedLatest);
        this.drawShown();
    }

    /**
     * Draws the bar with its start edge, end edge and progress end shifted
     * by the px given from where they are drawn at rest; the progress end
     * also follows `start`, so a move is `start = end`. `{}` returns to
     * rest. The rest edges stay the entry's.
     */
    showDragShift({ start = 0, end = 0, progress = 0 }) {
        this.dragShift = { start, end, progress };
        this.drawShown();
    }

    /** The x of the start edge, end edge and progress end at rest. */
    restEdges() {
        const x = this.getX();
        return {
            start: x,
            end: x + this.getWidth(),
            progress: x + this.getProgressWidth(),
        };
    }

    /** The x of the start edge, end edge and progress end as shown. */
    shownEdges() {
        const rest = this.restEdges();
        const { start, end, progress } = this.dragShift;
        return {
            start: rest.start + start,
            end: rest.end + end,
            progress: rest.progress + start + progress,
        };
    }

    /** The drag shifts that show the bar at `shown` edges, as `restEdges` gives them. */
    dragShiftsTo(shown) {
        const rest = this.restEdges();
        const start = shown.start - rest.start;
        return {
            start,
            end: shown.end - rest.end,
            progress: shown.progress - rest.progress - start,
        };
    }

    /** Forgets the drag shift without drawing; the next draw is at rest. */
    clearDragShift() {
        this.dragShift = { start: 0, end: 0, progress: 0 };
    }

    drawShown() {
        const { start, end } = this.dragShift;
        this.updateBarPosition({
            x: this.getX() + start,
            width: this.getWidth() + end - start,
        });
    }

    /** `x` and `width` span the entry's time; a milestone keeps its diamond's size. */
    updateBarPosition({ x = null, width = null }) {
        const isMilestone = this.entry.kind === 'milestone';
        if (x !== null) {
            this.$bar.setAttribute(
                'x',
                isMilestone ? x - this.$bar.getWidth() / 2 : x,
            );
            // Invalid entries draw no progress bar and so no highlight.
            if (this.$date_highlight)
                this.$date_highlight.style.left = x + 'px';
        }

        if (width !== null && !isMilestone) {
            const safeWidth = Math.max(0, width);
            this.$bar.setAttribute('width', safeWidth);
            if (this.$date_highlight)
                this.$date_highlight.style.width = safeWidth + 'px';
        }

        if (this.$group_caps) this.updateGroupCaps();
        this.updateLabelPosition();
        this.updateProgressBarPosition();
        this.updateHandlePosition();
        this.updateLate();
        this.updateOverdueEffort();
        this.drawUnavailable();
        const rest = this.barRect();
        this.$unavailable?.setAttribute(
            'transform',
            `translate(${this.$bar.getX() - rest.x} 0)`,
        );
        this.updateSlack();
        this.updateOffsetBars();
        this.updateArrowPosition();
    }

    updateProgressBarPosition() {
        if (!this.$bar_progress || this.chart.options.readonly) return;

        this.$bar_progress.setAttribute('x', this.$bar.getX());
        const { progress } = this.dragShift;
        this.$bar_progress.setAttribute(
            'width',
            Math.max(0, this.getProgressWidth() + progress),
        );
    }

    updateLabelPosition() {
        const bar = this.$bar;
        const label = this.group.querySelector('.bar-label');
        const img = this.group.querySelector('.bar-img');
        const imgMask = this.bar_group.querySelector('.img_mask');

        if (!label) return;

        const padding = 5;
        const shape = this.shape();
        // A label outside the bar starts after the end offset bar.
        const endOffset = this.offsets?.find(
            (g) => g.side === 'end' && g.x2 > g.x1,
        );
        const afterBarX =
            Math.max(shape.x + shape.width, endOffset?.x2 ?? -Infinity) +
            padding;
        const imageSize = this.getHeight() - 5;
        const xOffsetLabelImg = imageSize + 10;
        const labelWidth = label.getBBox().width;
        const barWidth = bar.getWidth();

        if (labelWidth > barWidth) {
            label.classList.add('big');
            if (img) {
                img.setAttribute('x', afterBarX);
                imgMask?.setAttribute('x', afterBarX);
                label.setAttribute('x', afterBarX - padding + xOffsetLabelImg);
            } else {
                label.setAttribute('x', afterBarX);
            }
        } else {
            label.classList.remove('big');
            if (img) {
                img.setAttribute('x', bar.getX() + padding);
                imgMask?.setAttribute('x', bar.getX() + padding);
                label.setAttribute(
                    'x',
                    bar.getX() + barWidth / 2 + xOffsetLabelImg,
                );
            } else {
                label.setAttribute(
                    'x',
                    bar.getX() + barWidth / 2 - labelWidth / 2,
                );
            }
        }
        this.updateOverdueLabel();
    }

    updateLabelPositionOnHorizontalScroll({ x, sx }) {
        const container = this.chart.$container;
        const label = this.group.querySelector('.bar-label');
        const img = this.group.querySelector('.bar-img');
        const imgMask = this.bar_group.querySelector('.img_mask');

        if (!label || label.classList.contains('big')) return;

        const barWidthLimit = this.$bar.getX() + this.$bar.getWidth();
        const newLabelX = label.getX() + x;
        const newImgX = img ? img.getX() + x : 0;
        const imgWidth = img ? img.getBBox().width + 7 : 7;
        const labelEndX = newLabelX + label.getBBox().width + 7;
        const viewportCentral = sx + container.clientWidth / 2;

        if (labelEndX < barWidthLimit && x > 0 && labelEndX < viewportCentral) {
            label.setAttribute('x', newLabelX);
            if (img) {
                img.setAttribute('x', newImgX);
                imgMask?.setAttribute('x', newImgX);
            }
        } else if (
            newLabelX - imgWidth > this.$bar.getX() &&
            x < 0 &&
            labelEndX > viewportCentral
        ) {
            label.setAttribute('x', newLabelX);
            if (img) {
                img.setAttribute('x', newImgX);
                imgMask?.setAttribute('x', newImgX);
            }
        }
        this.updateOverdueLabel();
    }

    updateHandlePosition() {
        if (this.entry.display.invalid || this.chart.options.readonly) return;

        const leftHandle = this.handle_group.querySelector('.handle.left');
        const rightHandle = this.handle_group.querySelector('.handle.right');
        const progressHandle = this.group.querySelector('.handle.progress');

        if (leftHandle) {
            leftHandle.setAttribute('x', this.$bar.getX() - HANDLE_WIDTH / 2);
        }
        if (rightHandle) {
            rightHandle.setAttribute(
                'x',
                this.$bar.getEndX() - HANDLE_WIDTH / 2,
            );
        }
        if (progressHandle) this.placeProgressHandle(progressHandle);
    }

    /**
     * Whether the progress handle fits between the resize handles: the bar
     * is wider than `PROGRESS_HANDLE_INSET` on each side.
     */
    progressHandleFits() {
        return this.$bar.getWidth() > 2 * PROGRESS_HANDLE_INSET;
    }

    /**
     * The progress handle's x: the progress fill's end, kept within the bar
     * and mapped linearly onto the bar less `PROGRESS_HANDLE_INSET` on each
     * side.
     */
    progressHandleX() {
        const x = this.$bar.getX();
        const end = this.$bar.getEndX();
        const fillEnd = Math.min(
            end,
            Math.max(x, this.$bar_progress.getEndX()),
        );
        if (!this.progressHandleFits()) return fillEnd;
        return (
            x +
            PROGRESS_HANDLE_INSET +
            (fillEnd - x) / this.progressHandleScale()
        );
    }

    /** The px the progress fill's end moves per px of the progress handle. */
    progressHandleScale() {
        if (!this.progressHandleFits()) return 1;
        const width = this.$bar.getWidth();
        return width / (width - 2 * PROGRESS_HANDLE_INSET);
    }

    /** Places the progress handle, hidden on a bar it does not fit. */
    placeProgressHandle(handle) {
        handle.setAttribute('cx', this.progressHandleX());
        handle.setAttribute(
            'visibility',
            this.progressHandleFits() ? 'visible' : 'hidden',
        );
    }

    /**
     * Where an arrow meets an edge as shown: the x of the `edge` of
     * PlannedSlot `planned` (an inner edge follows the shown span
     * proportionally), or, given the dependency `limit` in its `list` (matched by key, since a preview
     * replaces the limit objects), the outer
     * end of its offset bar when it has one; and the middle y of the shape. A
     * milestone's end is its diamond's tip.
     * @returns {{ x: number, y: number } | null} null while unscheduled
     */
    arrowEnd(planned, edge, list, limit) {
        const { entry } = this;
        const rest = this.restEdges();
        const shown = this.shownEdges();
        const offset =
            limit &&
            this.offsets?.find(
                (g) =>
                    g.side === edge &&
                    g.list === list &&
                    g.limit.ref === limit.ref &&
                    g.limit.edge === limit.edge &&
                    g.limit.side === limit.side,
            );
        let x;
        if (offset)
            x =
                (edge === 'start' ? offset.x1 : offset.x2) +
                this.dragShift[edge];
        else {
            const span = plannedSpan(entry, entry.planned[planned].id);
            if (!span) return null;
            const atRest = this.chart.viewport.dateToX(span[edge]);
            const restWidth = rest.end - rest.start;
            x = restWidth
                ? shown.start +
                  ((atRest - rest.start) * (shown.end - shown.start)) /
                      restWidth
                : atRest + this.dragShift.start;
        }
        const box = this.shape();
        if (entry.kind === 'milestone')
            x =
                edge === 'start'
                    ? Math.min(x, box.x)
                    : Math.max(x, box.x + box.width);
        return { x, y: box.y + box.height / 2 };
    }

    updateArrowPosition() {
        for (const arrow of this.arrows) {
            arrow.update();
        }
    }
}
