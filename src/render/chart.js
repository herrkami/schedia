import { $, createSVG } from './svg_utils';
import {
    parseInstant,
    ensureInstant,
    floor,
    isRelativeOffset,
    applyRelativeOffset,
    Temporal,
} from '../time/temporal_utils';
import Arrows from './arrows';
import Bars from './bars';
import Grid from './grid';
import Popup from './popup';
import Viewport from './viewport';

const NO_LAYOUT_MARGIN_PX = 1000;

/**
 * Chart - Visual layer composition and scroll/rendering policy
 *
 * Owns:
 * - All visual components and rendering orchestration (SVG, layers, visual managers)
 * - dateLimits: { minDate?, maxDate? } - scroll limits (undefined = infinite scrolling)
 * - Viewport: coordinate calculator; the Chart sizes its scroll range to the
 *   extent, now and the date limits
 *
 * The Chart decides what to render and manages scroll behavior.
 * The Viewport only handles coordinate conversion.
 */
export default class Chart {
    /**
     * @param {Object} deps
     * @param {Core} deps.core - Source of entries and edits
     * @param {Object} deps.options - Resolved display options
     * @param {Object} deps.config - View mode and step config
     * @param {Function} deps.emit - (name, payload) forwards host events
     */
    constructor({ core, options, config, emit }) {
        this.core = core;
        this.options = options;
        this.config = config;
        this.emit = emit;

        // DOM elements (set up in setupWrapper, the grid and the facade)
        this.$container = null;
        this.$dateLabels = null;
        this.$dateLabelsMajor = null;
        this.$dateLabelsMinor = null;
        this.$controls = null;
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

        // Date limits configuration - scroll limits
        this.dateLimitsConfig = null; // Raw config (may contain relative offsets)
        this.dateLimits = { minDate: undefined, maxDate: undefined }; // Resolved absolute limits

        // Major label elements for scroll tracking
        this.majorLabels = [];
    }

    get timeZone() {
        return this.core.state.timeZone;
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
                "The 'element' parameter must be a CSS selector string," +
                    ' an HTML DOM element or an SVG DOM element',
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
            columnWidthPx: options.columnWidth,
        };

        // Set column width CSS variable (visual concern)
        this.$container.style.setProperty(
            '--gv-column-width',
            options.columnWidth + 'px',
        );

        // Configure date limits
        this.configureDateLimits(options.bounds);

        const extent = this.extentOrNow();
        if (this.hasRelativeDateLimits()) {
            this.resolveDateLimits(extent.start, extent.end);
        }

        // Places the earliest entry at pixel svgCenterPx.
        const anchorDate = floor(
            extent.start,
            this._stepConfig.unit,
            this.timeZone,
        );
        this.setupViewport({
            anchorDate,
            columnWidthPx: options.columnWidth,
            stepInterval: options.stepInterval,
            stepUnit: options.stepUnit,
        });

        this.fitScrollRange();

        // Set up grid
        this.setupGrid(options.viewMode);

        // Initialize bars and arrows managers
        if (!this.bars) {
            this.bars = new Bars(this);
        }
        if (!this.arrows) {
            this.arrows = new Arrows(this);
        }
    }

    /** The core's extent, or now for both ends when there are no entries. */
    extentOrNow() {
        const now = this.core.now();
        return this.core.extent() ?? { start: now, end: now };
    }

    /** Earliest and latest of the extent, now and the date limits. */
    scrollRangeEnds() {
        const { start, end } = this.extentOrNow();
        const { minDate, maxDate } = this.dateLimits;
        const instants = [start, end, this.core.now(), minDate, maxDate].filter(
            Boolean,
        );
        const compare = Temporal.Instant.compare;
        return {
            start: instants.reduce((a, b) => (compare(a, b) <= 0 ? a : b)),
            end: instants.reduce((a, b) => (compare(a, b) >= 0 ? a : b)),
        };
    }

    /** A viewport width of scroll room beyond every end. */
    scrollMarginPx() {
        // Zero without layout (tests, detached containers).
        return this.$container.clientWidth || NO_LAYOUT_MARGIN_PX;
    }

    fitScrollRange() {
        const { start, end } = this.scrollRangeEnds();
        this.viewport.fitRange(start, end, this.scrollMarginPx());
    }

    /** Whether the scroll range no longer reaches every end with its margin. */
    scrollRangeOutdated() {
        const { start, end } = this.scrollRangeEnds();
        return !this.viewport.covers(start, end, this.scrollMarginPx());
    }

    /**
     * Set up viewport with scale parameters
     * @param {Object} options
     * @param {Temporal.Instant|string} options.anchorDate - The anchor date
     * @param {number} options.columnWidthPx - Pixels per step
     * @param {number} options.stepInterval - Number of units per step
     * @param {string} options.stepUnit - Unit type (day, hour, etc.)
     */
    setupViewport(options) {
        if (this.viewport) {
            // Update existing viewport
            this.viewport.setScale(
                options.columnWidthPx,
                options.stepInterval,
                options.stepUnit,
            );
            this.viewport.setAnchorDate(options.anchorDate);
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
            this.grid = new Grid(this);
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
    // DATE LIMITS MANAGEMENT
    // =========================================================================

    /**
     * Configure date limits from options
     * @param {Object|null} limitsConfig - Limits configuration or null for infinite
     */
    configureDateLimits(limitsConfig) {
        this.dateLimitsConfig = limitsConfig || null;
        this.dateLimits = { minDate: undefined, maxDate: undefined };
        this._initializeDateLimits();
    }

    /**
     * Initialize date limits from config, resolving absolute limits immediately
     * @private
     */
    _initializeDateLimits() {
        if (!this.dateLimitsConfig) {
            // null/undefined = infinite scrolling
            this.dateLimits = { minDate: undefined, maxDate: undefined };
            return;
        }

        // Resolve absolute limits now; relative limits will be resolved later
        if (this.dateLimitsConfig.min !== undefined) {
            if (!this._isRelativeDateLimit(this.dateLimitsConfig.min)) {
                this.dateLimits.minDate = ensureInstant(
                    this.dateLimitsConfig.min,
                    this.timeZone,
                );
            }
        }
        if (this.dateLimitsConfig.max !== undefined) {
            if (!this._isRelativeDateLimit(this.dateLimitsConfig.max)) {
                this.dateLimits.maxDate = ensureInstant(
                    this.dateLimitsConfig.max,
                    this.timeZone,
                );
            }
        }
    }

    /**
     * Check if a limit value is relative
     * @private
     */
    _isRelativeDateLimit(value) {
        return typeof value === 'string' && isRelativeOffset(value);
    }

    /**
     * Check if date limits have any relative components
     * @returns {boolean}
     */
    hasRelativeDateLimits() {
        if (!this.dateLimitsConfig) return false;
        return (
            this._isRelativeDateLimit(this.dateLimitsConfig.min) ||
            this._isRelativeDateLimit(this.dateLimitsConfig.max)
        );
    }

    /**
     * Resolve relative date limits from the entries' extent
     * @param {Temporal.Instant} earliestStart
     * @param {Temporal.Instant} latestEnd
     */
    resolveDateLimits(earliestStart, latestEnd) {
        if (!this.dateLimitsConfig) return;

        if (this._isRelativeDateLimit(this.dateLimitsConfig.min)) {
            this.dateLimits.minDate = applyRelativeOffset(
                this.dateLimitsConfig.min,
                earliestStart,
                this.timeZone,
            );
        }
        if (this._isRelativeDateLimit(this.dateLimitsConfig.max)) {
            this.dateLimits.maxDate = applyRelativeOffset(
                this.dateLimitsConfig.max,
                latestEnd,
                this.timeZone,
            );
        }
    }

    /**
     * Check if date limits are not set (allow unlimited scrolling)
     * @returns {boolean}
     */
    hasNoDateLimits() {
        return (
            this.dateLimitsConfig === null ||
            this.dateLimitsConfig === undefined
        );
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

    /** Moves the bars of changed entries to their current schedule. */
    refresh(ids) {
        this.bars?.refresh(ids);
    }

    /**
     * Clear all rendered content
     */
    clear() {
        this.$svg.innerHTML = '';
        this.$dateLabels?.remove?.();
        this.$current_highlight?.remove?.();
        this.$current_ball_highlight?.remove?.();
        this.$extras?.remove?.();
        this.popup?.hide?.();
        this.grid?.clearElements();
    }

    /**
     * Render all visual components
     */
    render() {
        this.clear();
        this.setupLayers();

        // Static structure — establishes SVG dimensions and clientWidth
        this.grid.renderBackground(this.layers.grid);

        // Entry visualization (not buffer-managed)
        this.bars.render(this.layers.bar);
        this.arrows.render(this.layers.arrow);

        // Buffer-managed elements
        this.viewport.initBuffer(this.$container);
        let { startDate, endDate } = this.viewport.getBufferDateRange();

        // Clamp to date limits
        const { minDate, maxDate } = this.dateLimits;
        if (minDate && Temporal.Instant.compare(startDate, minDate) < 0) {
            startDate = minDate;
        }
        if (maxDate && Temporal.Instant.compare(endDate, maxDate) > 0) {
            endDate = maxDate;
        }

        this.grid.renderRange(startDate, endDate);

        // Depends on buffered date labels for highlight
        this.grid.renderCurrentDateMarker();

        this.majorLabels = Array.from(
            this.$container.querySelectorAll('.label-major'),
        );
    }

    /**
     * Set scroll position to a specific date
     * @param {string|Temporal.Instant} date - Date to scroll to
     */
    scrollToDate(date) {
        if (this.hasNoDateLimits() && (!date || date === 'start')) {
            const { minBarStartPx } = this.bars.getExtentsPx();
            this.$container.scrollLeft = minBarStartPx;
            return;
        }

        if (!date || date === 'start') {
            date = this.extentOrNow().start;
        } else if (date === 'end') {
            date = this.extentOrNow().end;
        } else if (date === 'today') {
            return this.scrollToNow();
        } else if (typeof date === 'string') {
            date = parseInstant(date, this.timeZone);
        }

        const scrollPosPx = this.viewport.dateToX(
            ensureInstant(date, this.timeZone),
        );

        this.$container.scrollTo({
            left: scrollPosPx - this.config.step.column_width / 6,
            behavior: 'smooth',
        });

        this.updateCurrentMajorLabel();
    }

    /**
     * Update the current major label highlight based on scroll position
     */
    updateCurrentMajorLabel() {
        if (this.$current) {
            this.$current.classList.remove('current-major');
        }

        const current_date = this.viewport.xToDate(this.$container.scrollLeft);

        let current_label = this.config.view_mode.major_label(
            current_date,
            null,
            this.options.language,
            this.timeZone,
        );

        let $el = this.majorLabels.find(
            (el) => el.textContent === current_label,
        );

        if ($el) {
            const next_date = this.viewport.xToDate(
                this.$container.scrollLeft + $el.clientWidth,
            );
            current_label = this.config.view_mode.major_label(
                next_date,
                null,
                this.options.language,
                this.timeZone,
            );
            $el = this.majorLabels.find(
                (el) => el.textContent === current_label,
            );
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
            this.scrollToDate(res[0]);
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
     * Show popup for an entry
     * @param {Object} opts - Popup options
     */
    showPopup(opts) {
        if (this.options.popup === false) return;

        if (!this.popup) {
            this.popup = new Popup(
                this.$popup_wrapper,
                this.options.popup,
                this,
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
            '.grid-row, .date-labels, .unavailable-shade, .highlight-shade',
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
        if (!this.viewport.needsBufferUpdate(this.$container)) return;

        const { oldRange, newRange } = this.viewport.updateBufferRange(
            this.$container,
        );
        const viewport = this.viewport;

        // Remove elements outside the new buffer
        let newStartDate = viewport.xToDate(newRange.startPx);
        let newEndDate = viewport.xToDate(newRange.endPx);

        // Clamp to date limits - don't render beyond bounds
        const { minDate, maxDate } = this.dateLimits;
        if (minDate && Temporal.Instant.compare(newStartDate, minDate) < 0) {
            newStartDate = minDate;
        }
        if (maxDate && Temporal.Instant.compare(newEndDate, maxDate) > 0) {
            newEndDate = maxDate;
        }

        this.grid.removeElementsOutsideDates(newStartDate, newEndDate);

        // Create elements in the delta regions.
        // Shift boundaries by 1ms to avoid duplicating the seam date
        // that already has elements from the surviving buffer.
        const oldStartMs = viewport.xToDate(oldRange.startPx).epochMilliseconds;
        const oldEndMs = viewport.xToDate(oldRange.endPx).epochMilliseconds;

        // Left delta: new buffer extends further left than old
        if (newRange.startPx < oldRange.startPx) {
            const exclusiveEnd = Temporal.Instant.fromEpochMilliseconds(
                oldStartMs - 1,
            );
            if (Temporal.Instant.compare(newStartDate, exclusiveEnd) <= 0) {
                this.grid.renderRange(newStartDate, exclusiveEnd);
            }
        }

        // Right delta: new buffer extends further right than old
        if (newRange.endPx > oldRange.endPx) {
            const exclusiveStart = Temporal.Instant.fromEpochMilliseconds(
                oldEndMs + 1,
            );
            if (Temporal.Instant.compare(exclusiveStart, newEndDate) <= 0) {
                this.grid.renderRange(exclusiveStart, newEndDate);
            }
        }

        this.grid.bindHighlightLabels();

        // Update major labels reference (labels may have changed)
        this.majorLabels = Array.from(
            this.$container.querySelectorAll('.label-major'),
        );
    }

    /**
     * Bind scroll event handling (header tracking, adjust button, label movement)
     */
    bindScrollEvents() {
        let lastScrollLeftPx = 0;

        $.on(this.$container, 'scroll', (e) => {
            const scrollLeftPx = e.currentTarget.scrollLeft;
            const dPx = scrollLeftPx - lastScrollLeftPx;

            // Update current major label highlight
            const currentDate = this.viewport.xToDate(scrollLeftPx);
            let currentLabel = this.config.view_mode.major_label(
                currentDate,
                null,
                this.options.language,
                this.timeZone,
            );
            let $el = this.majorLabels.find(
                (el) => el.textContent === currentLabel,
            );

            if ($el) {
                const nextDate = this.viewport.xToDate(
                    scrollLeftPx + $el.clientWidth,
                );
                currentLabel = this.config.view_mode.major_label(
                    nextDate,
                    null,
                    this.options.language,
                    this.timeZone,
                );
                $el = this.majorLabels.find(
                    (el) => el.textContent === currentLabel,
                );
            }

            if ($el && $el !== this.$current) {
                if (this.$current) {
                    this.$current.classList.remove('current-major');
                }
                $el.classList.add('current-major');
                this.$current = $el;
            }

            lastScrollLeftPx = scrollLeftPx;

            // Update adjust button visibility
            const { minBarStartPx, maxBarStartPx, maxBarEndPx } =
                this.bars.getExtentsPx();

            if (scrollLeftPx > maxBarEndPx + 100) {
                this.$adjust.innerHTML = '&larr;';
                this.$adjust.classList.remove('hide');
                this.$adjust.onclick = () => {
                    this.$container.scrollTo({
                        left: maxBarStartPx,
                        behavior: 'smooth',
                    });
                };
            } else if (
                scrollLeftPx + e.currentTarget.offsetWidth <
                minBarStartPx - 100
            ) {
                this.$adjust.innerHTML = '&rarr;';
                this.$adjust.classList.remove('hide');
                this.$adjust.onclick = () => {
                    this.$container.scrollTo({
                        left: minBarStartPx,
                        behavior: 'smooth',
                    });
                };
            } else {
                this.$adjust.classList.add('hide');
            }

            // Auto-move labels on scroll
            if (dPx && this.options.auto_move_label) {
                for (const bar of this.bars.getAll()) {
                    bar.updateLabelPositionOnHorizontalScroll({
                        x: dPx,
                        sx: scrollLeftPx,
                    });
                }
            }
        });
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
