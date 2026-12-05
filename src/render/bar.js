import { $, createSVG, animateSVG } from './svg_utils';
import { scheduledEnd, scheduledStart } from '../core/index.js';
import { progressAt, progressEnd } from './progress.js';
import { shadeRects } from './shades.js';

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
        const { custom_class } = this.entry.display;
        this.group = createSVG('g', {
            class: 'bar-wrapper' + (custom_class ? ' ' + custom_class : ''),
            'data-id': this.entry.id,
        });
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

        const { custom_class } = this.entry.display;
        if (custom_class) {
            this.group.classList.add(custom_class);
        } else {
            this.group.classList = ['bar-wrapper'];
        }

        this.draw();
        this.bind();
    }

    draw() {
        this.drawBar();
        this.drawProgressBar();
        this.drawGaps();
        this.drawLabel();
        this.drawResizeHandles();

        if (this.entry.display.thumbnail) {
            this.drawThumbnail();
        }
    }

    drawBar() {
        const x = this.getX();
        const y = this.getY();
        const width = this.getWidth();
        const height = this.getHeight();
        const cornerRadius = this.chart.options.bar_corner_radius;

        this.$bar = createSVG('rect', {
            x,
            y,
            width,
            height,
            rx: cornerRadius,
            ry: cornerRadius,
            class: 'bar',
            append_to: this.bar_group,
        });

        if (this.entry.display.color) {
            this.$bar.style.fill = this.entry.display.color;
        }

        if (this.entry.display.invalid) {
            this.$bar.classList.add('bar-invalid');
        }

        animateSVG(this.$bar, 'width', 0, width);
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

        // Date highlight element in header
        this.$date_highlight = this.chart.createElement({
            classes: 'date-range-highlight hide',
            width: this.getWidth(),
            left: this.getX(),
        });
        this.chart.$dateLabelsMinor.prepend(this.$date_highlight);

        animateSVG(this.$bar_progress, 'width', 0, progressWidth);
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
        const { y, height } = { y: this.getY(), height: this.getHeight() };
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
        if (this.entry.display.invalid || this.chart.options.readonly) return;

        const handleWidth = 3;
        const height = this.getHeight();
        this.handles = [];

        if (!this.chart.options.readonly_dates) {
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

        if (!this.chart.options.readonly_progress) {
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

    /** Moves the drawn bar to its entry's scheduled slot and progress. */
    reposition() {
        this.updateBarPosition({ x: this.getX(), width: this.getWidth() });
    }

    updateBarPosition({ x = null, width = null }) {
        if (x !== null) {
            this.$bar.setAttribute('x', x);
            // Invalid entries draw no progress bar and so no highlight.
            if (this.$date_highlight)
                this.$date_highlight.style.left = x + 'px';
        }

        if (width !== null) {
            const safeWidth = Math.max(0, width);
            this.$bar.setAttribute('width', safeWidth);
            if (this.$date_highlight)
                this.$date_highlight.style.width = safeWidth + 'px';
        }

        this.updateLabelPosition();
        this.updateHandlePosition();
        this.updateProgressBarPosition();
        this.drawGaps();
        this.$gaps?.setAttribute(
            'transform',
            `translate(${this.$bar.getX() - this.getX()} 0)`,
        );
        this.updateArrowPosition();
    }

    updateProgressBarPosition() {
        if (this.entry.display.invalid || this.chart.options.readonly) return;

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
        const imageSize = this.getHeight() - 5;
        const xOffsetLabelImg = imageSize + 10;
        const labelWidth = label.getBBox().width;
        const barWidth = bar.getWidth();

        if (labelWidth > barWidth) {
            label.classList.add('big');
            if (img) {
                img.setAttribute('x', bar.getEndX() + padding);
                imgMask?.setAttribute('x', bar.getEndX() + padding);
                label.setAttribute('x', bar.getEndX() + xOffsetLabelImg);
            } else {
                label.setAttribute('x', bar.getEndX() + padding);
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
            $.on(this.group, 'mouseup', (e) => {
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
     * Compute progress percentage from current visual progress bar width
     * @returns {number} Progress percentage (0-100)
     */
    computeProgressFromPosition() {
        const { viewport } = this.chart;
        const instant = viewport.xToDate(this.$bar_progress.getEndX());
        const progress = Math.round(progressAt(this.entry.scheduled, instant));
        return Math.max(0, Math.min(100, progress));
    }

    /**
     * Called when drag/resize action is completed
     */
    setActionCompleted() {
        this.action_completed = true;
        setTimeout(() => (this.action_completed = false), 1000);
    }
}
