import { $, createSVG, animateSVG } from './svg_utils';
import {
    missedLatestOf,
    overdueEffortOf,
    scheduledEnd,
    scheduledStart,
    slackOf,
} from '../core/index.js';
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
    slackLine,
} from './slack.js';

const GROUP_BAR_HEIGHT_RATIO = 0.3;
const SLACK_TICK_HALF_HEIGHT = 4;
const LATE_LIMIT_REACH = 8;
export const LABEL_GAP = 3;

/** Pointer travel beyond which a press is a drag, not a click. */
export const DRAG_THRESHOLD_PX = 10;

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
        this.action_completed = false;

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

        this.customClasses = replaceClasses(
            this.group.classList,
            this.customClasses,
            this.entry.display.custom_class,
        );

        this.draw();
        this.bind();
    }

    draw() {
        this.drawBar();
        if (this.entry.kind === 'task') this.drawProgressBar();
        this.drawDateHighlight();
        this.drawGaps();
        this.drawSchedulingMarks();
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

    /** Shades the gaps between ScheduledSlots inside the bar. */
    drawGaps() {
        if (this.entry.display.invalid) return;
        if (!this.$gaps?.isConnected) {
            this.$gaps = createSVG('g', {
                class: 'bar-gaps',
                append_to: this.bar_group,
            });
        }
        this.$gaps.replaceChildren();
        const y = this.getY();
        const height = this.getHeight();
        for (const { x, width } of shadeRects(this.gapIntervals(), (instant) =>
            this.chart.viewport.dateToX(instant),
        )) {
            createSVG('rect', {
                x,
                y,
                width,
                height,
                class: 'bar-gap',
                append_to: this.$gaps,
            });
        }
    }

    /**
     * Slack line at the bar's rest position, behind the bar, the late
     * shade and the `critical` class. `missedLatest` is the entry's
     * `missedLatestOf`, the preview's while one is shown.
     */
    drawSchedulingMarks(
        missedLatest = missedLatestOf(this.chart.core.state, this.entry),
    ) {
        const { entry } = this;
        const later = slackOf(this.chart.core.state, entry)?.later ?? null;
        this.late = entry.display.invalid ? null : lateOf(entry, missedLatest);
        this.$marks?.remove();
        this.$late?.remove();
        this.$late = null;
        this.$overdue?.remove();
        this.$overdue = null;
        this.$marks = createSVG('g', { class: 'scheduling-marks' });
        this.bar_group.prepend(this.$marks);
        this.group.classList.toggle(
            'critical',
            !entry.display.invalid && isCritical(later),
        );
        if (entry.display.invalid) return;

        const bottomY = this.getY() + this.getHeight() - 1;
        const line = slackLine(entry, later, (instant) =>
            this.chart.viewport.dateToX(instant),
        );
        if (line) this.drawSlack(line, later, bottomY);
        this.drawLate(this.late);
        this.drawOverdueEffort();
    }

    drawSlack({ x1, x2 }, later, y) {
        const slack = createSVG('g', {
            class: 'slack',
            append_to: this.$marks,
        });
        createSVG('title', { append_to: slack }).textContent = slackHint(
            this.entry,
            later,
        );
        createSVG('line', {
            x1,
            x2,
            y1: y,
            y2: y,
            class: 'slack-line',
            append_to: slack,
        });
        createSVG('line', {
            x1: x2,
            x2,
            y1: y - SLACK_TICK_HALF_HEIGHT,
            y2: y + SLACK_TICK_HALF_HEIGHT,
            class: 'slack-tick',
            append_to: slack,
        });
        const label = createSVG('text', {
            x: (x1 + x2) / 2,
            y: y - SLACK_TICK_HALF_HEIGHT,
            class: 'slack-label',
            append_to: slack,
        });
        label.textContent = slackLabel(later);
        if (label.getBBox().width > x2 - x1) label.remove();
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
        const { core, viewport } = this.chart;
        const overdue = overdueEffortOf(core.state, entry);
        const done = progressEnd(entry.scheduled, entry.progress);
        if (!overdue || !done) return;
        const { y, height } = this.barRect();
        const x = viewport.dateToX(done);
        const width =
            Math.min(
                viewport.dateToX(core.now()),
                this.getX() + this.getWidth(),
            ) - x;
        if (width <= 0) return;
        this.$overdue = createSVG('g', { class: 'overdue-effort' });
        (this.$late ?? this.$bar_progress ?? this.$bar).after(this.$overdue);
        createSVG('title', { append_to: this.$overdue }).textContent =
            overdueEffortHint(entry, overdue);
        createSVG('rect', {
            x,
            y,
            width,
            height,
            class: 'overdue-effort-shade',
            append_to: this.$overdue,
        });
        const label = createSVG('text', {
            x: x + width / 2,
            y: y + height / 2,
            class: 'overdue-effort-label',
            append_to: this.$overdue,
        });
        label.textContent = overdueEffortLabel(overdue);
        this.updateOverdueLabel();
    }

    /** Shows the label only where it fits the mark and clears the name. */
    updateOverdueLabel() {
        const label = this.$overdue?.querySelector('.overdue-effort-label');
        if (!label) return;
        const shade = this.$overdue.querySelector('rect');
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

    gapIntervals() {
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

        const handleWidth = 3;
        const height = this.getHeight();
        this.handles = [];

        if (!this.chart.options.readonly_dates && kind === 'task') {
            // Right handle
            this.handles.push(
                createSVG('rect', {
                    x: this.$bar.getEndX() - handleWidth / 2,
                    y: this.$bar.getY() + height / 4,
                    width: handleWidth,
                    height: height / 2,
                    rx: 2,
                    ry: 2,
                    class: 'handle right',
                    append_to: this.handle_group,
                }),
            );

            // Left handle
            this.handles.push(
                createSVG('rect', {
                    x: this.$bar.getX() - handleWidth / 2,
                    y: this.$bar.getY() + height / 4,
                    width: handleWidth,
                    height: height / 2,
                    rx: 2,
                    ry: 2,
                    class: 'handle left',
                    append_to: this.handle_group,
                }),
            );
        }

        if (!this.chart.options.readonly_progress && this.$bar_progress) {
            this.$handle_progress = createSVG('circle', {
                cx: this.$bar_progress.getEndX(),
                cy:
                    this.$bar_progress.getY() +
                    this.$bar_progress.getHeight() / 2,
                r: 4.5,
                class: 'handle progress',
                append_to: this.handle_group,
            });
            this.handles.push(this.$handle_progress);
        }

        for (const handle of this.handles) {
            $.on(handle, 'mouseenter', () => handle.classList.add('active'));
            $.on(handle, 'mouseleave', () => handle.classList.remove('active'));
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
        this.reposition(missedLatest);
    }

    /**
     * Moves the drawn bar to its entry's ScheduledSlots, progress and slack.
     * @param missedLatest as in `drawSchedulingMarks`
     */
    reposition(missedLatest) {
        this.drawSchedulingMarks(missedLatest);
        this.updateBarPosition({ x: this.getX(), width: this.getWidth() });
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
        this.updateHandlePosition();
        this.updateProgressBarPosition();
        this.updateLate();
        this.drawGaps();
        const rest = this.barRect();
        this.$gaps?.setAttribute(
            'transform',
            `translate(${this.$bar.getX() - rest.x} 0)`,
        );
        this.$marks?.setAttribute(
            'transform',
            `translate(${this.$bar.getEndX() - rest.x - rest.width} 0)`,
        );
        this.updateArrowPosition();
    }

    updateProgressBarPosition() {
        if (!this.$bar_progress || this.chart.options.readonly) return;

        this.$bar_progress.setAttribute('x', this.$bar.getX());
        this.$bar_progress.setAttribute('width', this.getProgressWidth());
    }

    updateLabelPosition() {
        const bar = this.$bar;
        const label = this.group.querySelector('.bar-label');
        const img = this.group.querySelector('.bar-img');
        const imgMask = this.bar_group.querySelector('.img_mask');

        if (!label) return;

        const padding = 5;
        const shape = this.shape();
        const afterBarX = shape.x + shape.width + padding;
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
            leftHandle.setAttribute('x', this.$bar.getX());
        }
        if (rightHandle) {
            rightHandle.setAttribute('x', this.$bar.getEndX());
        }
        if (progressHandle) {
            progressHandle.setAttribute('cx', this.$bar_progress.getEndX());
        }
    }

    updateArrowPosition() {
        for (const arrow of this.arrows) {
            arrow.update();
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Event Binding
    // ─────────────────────────────────────────────────────────────────────────

    bind() {
        if (this.entry.display.invalid) return;
        this.setupClickEvent();
    }

    setupClickEvent() {
        $.on(this.group, 'mouseover', (event) => {
            this.chart.emit('hover', {
                entry: this.entry,
                x: event.screenX,
                y: event.screenY,
                event,
            });
        });

        // Click popup
        if (this.chart.options.popup_on === 'click') {
            let press = null;
            $.on(this.group, 'mousedown', (e) => {
                press = { clientX: e.clientX, clientY: e.clientY };
            });
            $.on(this.group, 'mouseup', (e) => {
                const wasClick = isClick(press, e);
                press = null;
                if (!wasClick) return;
                const posX = e.offsetX || e.layerX;
                if (this.$handle_progress) {
                    const cx = +this.$handle_progress.getAttribute('cx');
                    if (cx > posX - 1 && cx < posX + 1) return;
                }
                this.chart.showPopup({
                    x: e.offsetX || e.layerX,
                    y: e.offsetY || e.layerY,
                    entry: this.entry,
                    target: this.$bar,
                });
            });
        }

        // Hover popup with delay
        let timeout;
        $.on(this.group, 'mouseenter', (e) => {
            timeout = setTimeout(() => {
                if (this.chart.options.popup_on === 'hover') {
                    this.chart.showPopup({
                        x: e.offsetX || e.layerX,
                        y: e.offsetY || e.layerY,
                        entry: this.entry,
                        target: this.$bar,
                    });
                }
                this.$date_highlight?.classList.remove('hide');
            }, 200);
        });

        $.on(this.group, 'mouseleave', () => {
            clearTimeout(timeout);
            if (this.chart.options.popup_on === 'hover') {
                this.chart.popup?.hide?.();
            }
            this.$date_highlight?.classList.add('hide');
        });

        // Click event
        $.on(this.group, 'click', () => {
            this.chart.emit('click', { entry: this.entry });
        });

        // Double click event
        $.on(this.group, 'dblclick', () => {
            if (this.action_completed) return;
            this.group.classList.remove('active');
            if (this.chart.popup) {
                this.chart.popup.parent.classList.remove('hide');
            }
            this.chart.emit('double_click', { entry: this.entry });
        });

        // Touch double tap
        let tapedTwice = false;
        $.on(this.group, 'touchstart', (e) => {
            if (!tapedTwice) {
                tapedTwice = true;
                setTimeout(() => {
                    tapedTwice = false;
                }, 300);
                return false;
            }
            e.preventDefault();

            if (this.action_completed) return;
            this.group.classList.remove('active');
            if (this.chart.popup) {
                this.chart.popup.parent.classList.remove('hide');
            }
            this.chart.emit('double_click', { entry: this.entry });
        });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Interaction helpers (used by Bars during drags)
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Called when drag/resize action is completed
     */
    setActionCompleted() {
        this.action_completed = true;
        setTimeout(() => (this.action_completed = false), 1000);
    }
}
