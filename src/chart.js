import { $, createSVG } from './svg_utils';
import { parseInstant, ensureInstant, add, floor, isRelativeOffset, applyRelativeOffset, Temporal } from './temporal_utils';
import Arrows from './arrows';
import Bars from './bars';
import Grid from './grid';
import Popup from './popup';
import Viewport from './viewport';

/**
 * Chart - Visual layer composition and scroll/rendering policy
 *
 * Owns:
 * - All visual components and rendering orchestration (SVG, layers, visual managers)
 * - renderedRange: { start, end } - the time range currently rendered in SVG
 * - bounds: { min?, max? } - scroll limits (undefined = infinite scrolling)
 * - Viewport: pure coordinate calculator
 *
 * The Chart decides what to render and manages scroll behavior.
 * The Viewport only handles coordinate conversion.
 */
export default class Chart {
    /**
     * @param {Gantt} gantt - Reference to the Gantt instance
     */
    constructor(gantt) {
        this.gantt = gantt;

        // DOM elements (set up in setupWrapper)
        this.$container = null;
        this.$svg = null;
        this.$popup_wrapper = null;
        this.$extras = null;
        this.$adjust = null;
        this.$current = null;
        this.$current_highlight = null;
        this.$current_ball_highlight = null;

        // SVG layers
        this.layers = {};

        // Visual managers (initialized in setup)
        this.viewport = null;
        this.grid = null;
        this.bars = null;
        this.arrows = null;
        this.popup = null;

        // Rendered range - what time range is currently rendered in SVG
        this.renderedRange = { start: null, end: null };

        // Bounds configuration - scroll limits
        this._boundsConfig = null;  // Raw config (may contain relative offsets)
        this.bounds = { min: undefined, max: undefined };  // Resolved absolute bounds

        // Major label elements for scroll tracking
        this.majorLabels = [];
    }

    /**
     * Set up the DOM wrapper and SVG element
     * @param {string|HTMLElement|SVGElement} element - Wrapper element or selector
     */
    setupWrapper(element) {
        let svg_element, wrapper_element;

        // CSS Selector is passed
        if (typeof element === 'string') {
            let el = document.querySelector(element);
            if (!el) {
                throw new ReferenceError(
                    `CSS selector "${element}" could not be found in DOM`,
                );
            }
            element = el;
        }

        // get the SVGElement
        if (element instanceof HTMLElement) {
            wrapper_element = element;
            svg_element = element.querySelector('svg');
        } else if (element instanceof SVGElement) {
            svg_element = element;
        } else {
            throw new TypeError(
                'Frappe Gantt only supports usage of a string CSS selector,' +
                " HTML DOM element or SVG DOM element for the 'element' parameter",
            );
        }

        // svg element
        if (!svg_element) {
            this.$svg = createSVG('svg', {
                append_to: wrapper_element,
                class: 'gantt',
            });
        } else {
            this.$svg = svg_element;
            this.$svg.classList.add('gantt');
        }

        // wrapper element
        this.$container = this.createElement({
            classes: 'gantt-container',
            appendTo: this.$svg.parentElement,
        });

        this.$container.appendChild(this.$svg);
        this.$popup_wrapper = this.createElement({
            classes: 'popup-wrapper',
            appendTo: this.$container,
        });
    }

    // =========================================================================
    // CHART SETUP
    // =========================================================================

    /**
     * Set up all chart components
     * @param {Object} options
     * @param {Object} options.taskExtent - Task time extent {earliestStart, latestEnd}
     * @param {number} options.columnWidth - Column width in pixels
     * @param {number} options.stepInterval - Step interval value
     * @param {string} options.stepUnit - Step unit (day, hour, etc.)
     * @param {Object} [options.bounds] - Bounds config {min, max} or null for infinite
     * @param {Object} options.viewMode - View mode configuration
     */
    setup(options) {
        // Store step config for range computations
        this._stepConfig = {
            interval: options.stepInterval,
            unit: options.stepUnit,
            columnWidth: options.columnWidth,
        };

        // Set column width CSS variable (visual concern)
        this.$container.style.setProperty(
            '--gv-column-width',
            options.columnWidth + 'px',
        );

        // Configure bounds
        this.configureBounds(options.bounds);

        // Resolve relative bounds from task extent
        if (this.hasRelativeBounds() && options.taskExtent) {
            this.updateBoundsFromTaskExtent(
                options.taskExtent.earliestStart,
                options.taskExtent.latestEnd
            );
        }

        // Compute rendered range (Chart owns this computation)
        this.computeRenderedRange(options.taskExtent);

        // Set up viewport (pure coordinate calculator).
        // originDate = content start (floored earliest task date).
        // This places the first task at pixel offsetPx.
        // renderedRange.start is further in the past and maps to pixel ~0,
        // so dates cover the full scroll room.
        const originDate = floor(options.taskExtent.earliestStart, this._stepConfig.unit);
        this.setupViewport({
            originDate,
            columnWidth: options.columnWidth,
            stepInterval: options.stepInterval,
            stepUnit: options.stepUnit,
        });

        // Set up grid
        this.setupGrid(options.viewMode);

        // Initialize bars and arrows managers
        if (!this.bars) {
            this.bars = new Bars(this.gantt);
        }
        if (!this.arrows) {
            this.arrows = new Arrows(this.gantt);
        }
    }

    /**
     * Compute the rendered range based on task extent and container size.
     *
     * The rendered range determines which dates have grid elements.
     * Scroll room beyond this range is provided by viewport.offsetPx
     * (a pixel offset that places content at a high x, leaving native
     * scroll room to the left without needing extra date columns).
     *
     * @param {Object} taskExtent - {earliestStart, latestEnd}
     */
    computeRenderedRange(taskExtent) {
        const { interval, unit, columnWidth } = this._stepConfig;

        // Padding must cover the scroll room provided by viewport.offsetPx.
        // This ensures dates exist throughout the scrollable pixel range.
        // originDate (ganttStart) sits at pixel offsetPx; renderedRange.start
        // is paddingColumns earlier and maps to pixel ~0.
        // const offsetPx = this.viewport.offsetPx; // viewport default
        const offsetPx = 10000; // viewport default
        const paddingColumns = Math.floor(offsetPx / columnWidth);

        const ganttStart = floor(taskExtent.earliestStart, unit);
        this.renderedRange.start = add(ganttStart, -(paddingColumns * interval), unit);

        const ganttEnd = taskExtent.latestEnd;
        this.renderedRange.end = add(ganttEnd, paddingColumns * interval, unit);

        // Ensure today is in range if today_button is enabled
        if (this.gantt.options.today_button) {
            const containerWidth = this.$container?.clientWidth || 0;
            const columnsNeeded = containerWidth > 0
                ? Math.ceil(containerWidth / columnWidth) + 1
                : 30;
            const now = Temporal.Now.instant();
            const bufferDate = add(now, columnsNeeded * interval, unit);
            if (Temporal.Instant.compare(bufferDate, this.renderedRange.end) > 0) {
                this.renderedRange.end = bufferDate;
            }
            if (Temporal.Instant.compare(now, this.renderedRange.start) < 0) {
                this.renderedRange.start = add(
                    floor(now, unit),
                    -(paddingColumns * interval),
                    unit
                );
            }
        }
    }

    /**
     * Set up viewport with scale parameters
     * @param {Object} options
     * @param {Temporal.Instant|string} options.origin - The instant at x=0
     * @param {number} options.columnWidth - Pixels per step
     * @param {number} options.stepInterval - Number of units per step
     * @param {string} options.stepUnit - Unit type (day, hour, etc.)
     */
    setupViewport(options) {
        if (this.viewport) {
            // Update existing viewport
            this.viewport.setScale(
                options.columnWidth,
                options.stepInterval,
                options.stepUnit
            );
            this.viewport.setOriginDate(options.originDate);
        } else {
            this.viewport = new Viewport(options);
        }
    }

    /**
     * Set up grid component
     * @param {Object} viewMode - View mode configuration
     */
    setupGrid(viewMode) {
        if (!this.grid) {
            this.grid = new Grid({
                chart: this,
                gantt: this.gantt,
            });
        }
        if (viewMode) {
            this.grid.setViewMode(viewMode);
        }
    }

    /**
     * Set the view mode for the grid
     * @param {Object} viewMode - View mode configuration
     */
    setViewMode(viewMode) {
        if (this.grid) {
            this.grid.setViewMode(viewMode);
        }
    }

    // =========================================================================
    // BOUNDS MANAGEMENT
    // =========================================================================

    /**
     * Configure bounds from options
     * @param {Object|null} boundsConfig - Bounds configuration or null for infinite
     */
    configureBounds(boundsConfig) {
        this._boundsConfig = boundsConfig || null;
        this.bounds = { min: undefined, max: undefined };
        this._initializeBounds();
    }

    /**
     * Initialize bounds from config, resolving absolute bounds immediately
     * @private
     */
    _initializeBounds() {
        if (!this._boundsConfig) {
            // null/undefined = infinite scrolling
            this.bounds = { min: undefined, max: undefined };
            return;
        }

        // Resolve absolute bounds now; relative bounds will be resolved later
        if (this._boundsConfig.min !== undefined) {
            if (!this._isRelativeBound(this._boundsConfig.min)) {
                this.bounds.min = ensureInstant(this._boundsConfig.min);
            }
        }
        if (this._boundsConfig.max !== undefined) {
            if (!this._isRelativeBound(this._boundsConfig.max)) {
                this.bounds.max = ensureInstant(this._boundsConfig.max);
            }
        }
    }

    /**
     * Check if a bound value is relative
     * @private
     */
    _isRelativeBound(value) {
        return typeof value === 'string' && isRelativeOffset(value);
    }

    /**
     * Check if bounds have any relative components
     * @returns {boolean}
     */
    hasRelativeBounds() {
        if (!this._boundsConfig) return false;
        return this._isRelativeBound(this._boundsConfig.min) ||
            this._isRelativeBound(this._boundsConfig.max);
    }

    /**
     * Update absolute bounds from task extent (resolves relative bounds)
     * @param {Temporal.Instant} earliestStart - Earliest task start
     * @param {Temporal.Instant} latestEnd - Latest task end
     */
    updateBoundsFromTaskExtent(earliestStart, latestEnd) {
        if (!this._boundsConfig) return;

        if (this._isRelativeBound(this._boundsConfig.min)) {
            this.bounds.min = applyRelativeOffset(this._boundsConfig.min, earliestStart);
        }
        if (this._isRelativeBound(this._boundsConfig.max)) {
            this.bounds.max = applyRelativeOffset(this._boundsConfig.max, latestEnd);
        }
    }

    /**
     * Check if bounds are infinite (allow unlimited scrolling)
     * @returns {boolean}
     */
    isInfinite() {
        return this._boundsConfig === null || this._boundsConfig === undefined;
    }

    /**
     * Check if scrolling is allowed in a direction
     * @param {string} direction - 'past' or 'future'
     * @returns {boolean}
     */
    canScroll(direction) {
        if (direction === 'past') {
            return this.bounds.min === undefined ||
                Temporal.Instant.compare(this.renderedRange.start, this.bounds.min) > 0;
        } else {
            return this.bounds.max === undefined ||
                Temporal.Instant.compare(this.renderedRange.end, this.bounds.max) < 0;
        }
    }


    // =========================================================================
    // SVG LAYERS
    // =========================================================================

    /**
     * Set up SVG layers for rendering
     */
    setupLayers() {
        this.layers = {};
        const layerNames = ['grid', 'arrow', 'progress', 'bar'];

        for (const layer of layerNames) {
            this.layers[layer] = createSVG('g', {
                class: layer,
                append_to: this.$svg,
            });
        }

        this.$extras = this.createElement({
            classes: 'extras',
            appendTo: this.$container,
        });

        this.$adjust = this.createElement({
            classes: 'adjust hide',
            appendTo: this.$extras,
            type: 'button',
        });
        this.$adjust.innerHTML = '&larr;';
    }

    /**
     * Clear all rendered content
     */
    clear() {
        this.$svg.innerHTML = '';
        this.gantt.$dateLabels?.remove?.();
        this.$current_highlight?.remove?.();
        this.$current_ball_highlight?.remove?.();
        this.$extras?.remove?.();
        this.popup?.hide?.();
        this.grid?.clearBufferedElements();
    }

    /**
     * Render all visual components
     */
    render() {
        this.clear();
        this.setupLayers();

        // Static structure — establishes SVG dimensions and clientWidth
        this.grid.renderBackground(this.layers.grid);

        // Task visualization (not buffer-managed)
        this.bars.render(this.layers.bar);
        this.arrows.render(this.layers.arrow);

        // Buffer-managed elements
        this.viewport.initBuffer(this.$container);
        const { start, end } = this.viewport.getBufferedRange();
        this.grid.renderBuffered(start, end);

        // Depends on buffered date labels for highlight
        this.grid.renderCurrentDateMarker();

        this.majorLabels = Array.from(
            this.$container.querySelectorAll('.label-major')
        );
    }

    /**
     * Set scroll position to a specific date
     * @param {string|Temporal.Instant} date - Date to scroll to
     */
    setScrollPosition(date) {
        const gantt = this.gantt;

        if (this.isInfinite() && (!date || date === 'start')) {
            const [min_start] = this.getStartEndPositions();
            this.$container.scrollLeft = min_start;
            return;
        }

        if (!date || date === 'start') {
            date = this.renderedRange.start;
        } else if (date === 'end') {
            date = this.renderedRange.end;
        } else if (date === 'today') {
            return this.scrollToNow();
        } else if (typeof date === 'string') {
            date = parseInstant(date);
        }

        const scroll_pos = this.viewport.dateToX(ensureInstant(date));

        this.$container.scrollTo({
            left: scroll_pos - gantt.config.step.column_width / 6,
            behavior: 'smooth',
        });

        this.updateCurrentMajorLabel();
    }

    /**
     * Update the current major label highlight based on scroll position
     */
    updateCurrentMajorLabel() {
        const gantt = this.gantt;

        if (this.$current) {
            this.$current.classList.remove('current-major');
        }

        const current_date = this.viewport.xToDate(this.$container.scrollLeft);

        let current_label = gantt.config.view_mode.major_label(
            current_date,
            null,
            gantt.options.language,
        );

        let $el = this.majorLabels.find(
            (el) => el.textContent === current_label,
        );

        if ($el) {
            const next_date = this.viewport.xToDate(
                this.$container.scrollLeft + $el.clientWidth
            );
            current_label = gantt.config.view_mode.major_label(
                next_date,
                null,
                gantt.options.language,
            );
            $el = this.majorLabels.find((el) => el.textContent === current_label);
        }

        if ($el) {
            $el.classList.add('current-major');
            this.$current = $el;
        }
    }

    /**
     * Scroll to the current date (today)
     */
    scrollToNow() {
        const res = this.getClosestGridDate();
        if (res) {
            this.setScrollPosition(res[0]);
        }
    }

    /**
     * Get the closest date element to now
     * @returns {[Temporal.Instant, Element] | null}
     */
    getClosestGridDate() {
        return this.grid.getClosestGridDate();
    }

    /**
     * Get start, max start, and max end positions of all bars
     * @returns {[number, number, number]}
     */
    getStartEndPositions() {
        const bars = this.bars.getAll();
        if (!bars.length) return [0, 0, 0];

        let { x, width } = bars[0].group.getBBox();
        let min_start = x;
        let max_start = x;
        let max_end = x + width;

        for (const bar of bars) {
            const bbox = bar.group.getBBox();
            if (bbox.x < min_start) min_start = bbox.x;
            if (bbox.x > max_start) max_start = bbox.x;
            if (bbox.x + bbox.width > max_end) max_end = bbox.x + bbox.width;
        }

        return [min_start, max_start, max_end];
    }

    /**
     * Show popup for a task
     * @param {Object} opts - Popup options
     */
    showPopup(opts) {
        const gantt = this.gantt;
        if (gantt.options.popup === false) return;

        if (!this.popup) {
            this.popup = new Popup(
                this.$popup_wrapper,
                gantt.options.popup,
                gantt,
            );
        }
        this.popup.show(opts);
    }

    /**
     * Hide the popup
     */
    hidePopup() {
        this.popup?.hide();
    }

    /**
     * Unselect all elements
     */
    unselectAll() {
        if (this.popup) {
            this.popup.parent.classList.add('hide');
        }
        this.$container
            .querySelectorAll('.date-range-highlight')
            .forEach((k) => k.classList.add('hide'));
    }

    /**
     * Bind click events to grid elements (unselect on click)
     */
    bindGridClick() {
        $.on(
            this.$container,
            'click',
            '.grid-row, .date-labels, .ignored-bar, .holiday-highlight',
            () => {
                this.unselectAll();
                this.hidePopup();
            },
        );
    }

    /**
     * Bind buffer-aware scroll behavior.
     * On scroll, checks if the viewport buffer needs updating and tells
     * Grid to create/remove elements accordingly.
     * Replaces bindInfiniteScroll().
     */
    bindBufferScroll() {
        let rafId = null;

        $.on(this.$container, 'scroll', () => {
            if (rafId) return;
            rafId = requestAnimationFrame(() => {
                rafId = null;
                this._onBufferScroll();
            });
        });
    }

    /**
     * Handle buffer update on scroll.
     * @private
     */
    _onBufferScroll() {
        const result = this.viewport.updateBuffer(this.$container);
        if (!result) return;

        const { oldRange, newRange } = result;
        const viewport = this.viewport;

        // Remove elements outside the new buffer
        const newStart = viewport.xToDate(newRange.startPx);
        const newEnd = viewport.xToDate(newRange.endPx);
        this.grid.removeElementsOutsideBuffer(newStart, newEnd);

        // Create elements in the delta regions.
        // Shift boundaries by 1ms to avoid duplicating the seam date
        // that already has elements from the surviving buffer.
        const oldStartMs = viewport.xToDate(oldRange.startPx).epochMilliseconds;
        const oldEndMs = viewport.xToDate(oldRange.endPx).epochMilliseconds;

        // Left delta: new buffer extends further left than old
        if (newRange.startPx < oldRange.startPx) {
            const exclusiveEnd = Temporal.Instant.fromEpochMilliseconds(oldStartMs - 1);
            this.grid.renderBuffered(newStart, exclusiveEnd);
        }

        // Right delta: new buffer extends further right than old
        if (newRange.endPx > oldRange.endPx) {
            const exclusiveStart = Temporal.Instant.fromEpochMilliseconds(oldEndMs + 1);
            this.grid.renderBuffered(exclusiveStart, newEnd);
        }

        // Rebind holiday labels for newly created elements
        this.grid.bindHolidayLabels();

        // Update major labels reference (labels may have changed)
        this.majorLabels = Array.from(
            this.$container.querySelectorAll('.label-major')
        );
    }

    /**
     * Bind scroll event handling (header tracking, adjust button, label movement)
     */
    bindScrollEvents() {
        const gantt = this.gantt;
        let lastScrollLeft = 0;

        $.on(this.$container, 'scroll', (e) => {
            const scrollLeft = e.currentTarget.scrollLeft;
            const dx = scrollLeft - lastScrollLeft;

            // Update current major label highlight
            const currentDate = this.viewport.xToDate(scrollLeft);
            let currentLabel = gantt.config.view_mode.major_label(
                currentDate,
                null,
                gantt.options.language,
            );
            let $el = this.majorLabels.find((el) => el.textContent === currentLabel);

            if ($el) {
                const nextDate = this.viewport.xToDate(scrollLeft + $el.clientWidth);
                currentLabel = gantt.config.view_mode.major_label(
                    nextDate,
                    null,
                    gantt.options.language,
                );
                $el = this.majorLabels.find((el) => el.textContent === currentLabel);
            }

            if ($el && $el !== this.$current) {
                if (this.$current) {
                    this.$current.classList.remove('current-major');
                }
                $el.classList.add('current-major');
                this.$current = $el;
            }

            lastScrollLeft = scrollLeft;

            // Update adjust button visibility
            const [minStart, maxStart, maxEnd] = this.getStartEndPositions();

            if (scrollLeft > maxEnd + 100) {
                this.$adjust.innerHTML = '&larr;';
                this.$adjust.classList.remove('hide');
                this.$adjust.onclick = () => {
                    this.$container.scrollTo({ left: maxStart, behavior: 'smooth' });
                };
            } else if (scrollLeft + e.currentTarget.offsetWidth < minStart - 100) {
                this.$adjust.innerHTML = '&rarr;';
                this.$adjust.classList.remove('hide');
                this.$adjust.onclick = () => {
                    this.$container.scrollTo({ left: minStart, behavior: 'smooth' });
                };
            } else {
                this.$adjust.classList.add('hide');
            }

            // Auto-move labels on scroll
            if (dx && gantt.options.auto_move_label) {
                for (const bar of this.bars.getAll()) {
                    bar.updateLabelPositionOnHorizontalScroll({
                        x: dx,
                        sx: scrollLeft,
                    });
                }
            }
        });
    }

    /**
     * Get bar by task ID
     * @param {string} id - Task UID
     * @returns {Bar|undefined}
     */
    getBar(id) {
        return this.bars.get(id);
    }

    /**
     * Get all bars
     * @returns {Bar[]}
     */
    getAllBars() {
        return this.bars.getAll();
    }

    /**
     * Get all arrows
     * @returns {Arrow[]}
     */
    getAllArrows() {
        return this.arrows.getAll();
    }

    /**
     * Create an HTML element with positioning
     * @param {Object} options - Element options
     * @returns {HTMLElement}
     */
    createElement({ left, top, width, height, id, classes, appendTo, type }) {
        const $el = document.createElement(type || 'div');
        for (const cls of classes.split(' ')) {
            $el.classList.add(cls);
        }
        $el.style.top = top + 'px';
        $el.style.left = left + 'px';
        if (id) $el.id = id;
        if (width) $el.style.width = width + 'px';
        if (height) $el.style.height = height + 'px';
        if (appendTo) appendTo.appendChild($el);
        return $el;
    }
}