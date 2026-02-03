import {
    ensureInstant,
    toPlainDateTime,
    toInstant,
    Temporal,
    parseDuration,
    add,
    format,
} from './temporal_utils';
import { $, createSVG } from './svg_utils';

/**
 * Grid - Manages grid rendering for the Gantt chart
 *
 * Responsibilities:
 * - Grid background, rows, and tick lines
 * - Date label containers and positioning
 * - Holiday/weekend highlights
 * - Current date marker
 */
export default class Grid {
    /**
     * @param {Object} options
     * @param {Chart} options.chart - Chart instance (owns viewport and renderedRange)
     * @param {Gantt} options.gantt - Gantt instance for config and predicates
     */
    constructor(options) {
        this.chart = options.chart;
        this.gantt = options.gantt;

        // Step configuration (visual grid rhythm)
        this.step = {
            interval: 1,
            unit: 'day',
            columnWidth: 45,
        };

        // Label format functions
        this.labelFormat = {
            major: () => '',
            minor: () => '',
        };

        // Cached dates for the current view (generated on-demand)
        this._cachedDates = null;
        this._cacheKey = null;

        // Buffer-managed element tracking
        this._bufferedElements = []; // { epochMs, el }
        this._hatchPatternAdded = false;
    }

    /**
     * Update step configuration from view mode
     * @param {Object} viewMode - View mode object from defaults
     */
    setViewMode(viewMode) {
        const duration = parseDuration(viewMode.step);

        // Extract interval and unit from the view mode step
        if (duration.years) {
            this.step.interval = duration.years;
            this.step.unit = 'year';
        } else if (duration.months) {
            this.step.interval = duration.months;
            this.step.unit = 'month';
        } else if (duration.weeks) {
            this.step.interval = duration.weeks * 7;
            this.step.unit = 'day';
        } else if (duration.days) {
            this.step.interval = duration.days;
            this.step.unit = 'day';
        } else if (duration.hours) {
            this.step.interval = duration.hours;
            this.step.unit = 'hour';
        } else if (duration.minutes) {
            this.step.interval = duration.minutes;
            this.step.unit = 'minute';
        } else {
            this.step.interval = 1;
            this.step.unit = 'day';
        }

        this.step.columnWidth = viewMode.column_width || this.gantt.options.column_width || 45;
        this.step.duration = duration;
        this.viewMode = viewMode;

        // Set up label format functions
        this._setupLabelFormats(viewMode);

        // Invalidate cache
        this._cachedDates = null;
    }

    /**
     * Set up label format functions from view mode
     * @private
     */
    _setupLabelFormats(viewMode) {
        const lang = this.gantt.options.language;

        let major = viewMode.major_label;
        let minor = viewMode.minor_label;

        if (!major) {
            this.labelFormat.major = () => '';
        } else if (typeof major === 'string') {
            this.labelFormat.major = (instant, _lastInstant) =>
                format(instant, major, lang);
        } else {
            this.labelFormat.major = (instant, lastInstant) =>
                major(instant, lastInstant, lang);
        }

        if (!minor) {
            this.labelFormat.minor = () => '';
        } else if (typeof minor === 'string') {
            this.labelFormat.minor = (instant, _lastInstant) =>
                format(instant, minor, lang);
        } else {
            this.labelFormat.minor = (instant, lastInstant) =>
                minor(instant, lastInstant, lang);
        }
    }

    /**
     * Generate dates for the visible range
     * Uses caching to avoid regenerating on every render
     * @returns {Array<Temporal.Instant>}
     */
    getDates() {
        const start = this.chart.renderedRange.start;
        const end = this.chart.renderedRange.end;
        const cacheKey = `${start.epochMilliseconds}-${end.epochMilliseconds}-${this.viewMode?.step}`;

        if (this._cachedDates && this._cacheKey === cacheKey) {
            return this._cachedDates;
        }

        const dates = [start];
        let curPdt = toPlainDateTime(start);
        const endPdt = toPlainDateTime(end);
        const stepDuration = this.step.duration;

        while (Temporal.PlainDateTime.compare(curPdt, endPdt) < 0) {
            curPdt = curPdt.add(stepDuration);
            dates.push(toInstant(curPdt));
        }

        this._cachedDates = dates;
        this._cacheKey = cacheKey;
        return dates;
    }

    /**
     * Generate step-aligned dates within a specific date range.
     * Efficiently skips to the approximate starting position.
     * @param {Temporal.Instant} startDate
     * @param {Temporal.Instant} endDate
     * @returns {Array<Temporal.Instant>}
     */
    getDatesInRange(startDate, endDate) {
        const rangeStart = this.chart.renderedRange.start;
        const viewport = this.chart.viewport;
        const stepDuration = this.step.duration;

        // Pixel distance from rendered range start to the desired start
        const pxFromRangeStart = Math.max(0,
            viewport.dateToX(startDate) - viewport.dateToX(rangeStart));
        const skipSteps = Math.max(0, Math.floor(pxFromRangeStart / this.step.columnWidth) - 1);

        // Jump to approximate position using PlainDateTime for calendar correctness
        let curPdt = toPlainDateTime(rangeStart);
        if (skipSteps > 0) {
            const unitKey = this.step.unit + 's'; // days, hours, months, years, minutes
            curPdt = curPdt.add({ [unitKey]: skipSteps * this.step.interval });
        }

        const dates = [];
        const startMs = startDate.epochMilliseconds;
        const endPdt = toPlainDateTime(endDate);

        while (Temporal.PlainDateTime.compare(curPdt, endPdt) <= 0) {
            const instant = toInstant(curPdt);
            if (instant.epochMilliseconds >= startMs) {
                dates.push(instant);
            }
            curPdt = curPdt.add(stepDuration);
        }

        return dates;
    }

    /**
     * Get date information for rendering
     * @returns {Array<Object>} Array of date info objects with x, text, etc.
     */
    getDatesToDraw() {
        const dates = this.getDates();
        let lastDateInfo = null;

        return dates.map((instant) => {
            const info = this._getDateInfo(instant, lastDateInfo);
            lastDateInfo = info;
            return info;
        });
    }

    /**
     * Get info for a single date
     * @private
     */
    _getDateInfo(instant, lastDateInfo) {
        const lastInstant = lastDateInfo ? lastDateInfo.instant : null;

        const x = this.chart.viewport.dateToX(instant);

        const dateFormat = this.viewMode.date_format || this.gantt.options.date_format;

        return {
            instant,
            date: instant, // backward compatibility
            formattedDate: this._sanitize(
                format(instant, dateFormat, this.gantt.options.language)
            ),
            columnWidth: this.step.columnWidth,
            x,
            majorText: this.labelFormat.major(instant, lastInstant),
            minorText: this.labelFormat.minor(instant, lastInstant),
            majorY: 17,
            minorY: this.gantt.options.date_labels_major_height + 5,
        };
    }

    // =========================================================================
    // STATIC RENDERING
    // =========================================================================

    /**
     * Render all static grid elements: background rect, rows, horizontal lines,
     * and date label containers. Establishes SVG dimensions and clientWidth.
     * @param {SVGElement} layer - The grid SVG layer
     */
    renderBackground(layer) {
        this.layer = layer;
        this.$container = this.chart.$container;

        const gantt = this.gantt;
        const opts = gantt.options;
        const dates = this.getDates();
        const dateRangeWidth = dates.length * this.step.columnWidth;
        const offsetPx = this.chart.viewport.offsetPx;
        const totalWidth = dateRangeWidth + offsetPx;
        const gridHeight = this._calculateGridHeight();
        const headerHeight = opts.date_labels_minor_height + opts.date_labels_major_height + 10;
        const rowHeight = opts.bar_height + opts.padding;

        this.gridHeight = gridHeight;
        this._totalWidth = totalWidth;

        // Background rect
        createSVG('rect', {
            x: 0,
            y: 0,
            width: totalWidth,
            height: gridHeight,
            class: 'grid-background',
            append_to: this.chart.$svg,
        });

        $.attr(this.chart.$svg, {
            height: gridHeight,
            width: totalWidth,
        });

        if (opts.container_height === 'auto') {
            this.$container.style.height = gridHeight + 'px';
        }

        // Row rects
        const rowsLayer = createSVG('g', { append_to: layer });
        for (let y = headerHeight; y < gridHeight; y += rowHeight) {
            createSVG('rect', {
                x: 0,
                y,
                width: totalWidth,
                height: rowHeight,
                class: 'grid-row',
                append_to: rowsLayer,
            });
        }

        // Horizontal lines
        if (opts.lines !== 'none' && opts.lines !== 'vertical') {
            const $linesLayer = createSVG('g', {
                class: 'lines_layer',
                append_to: layer,
            });

            for (let y = headerHeight; y < gridHeight; y += rowHeight) {
                createSVG('line', {
                    x1: 0,
                    y1: y + rowHeight,
                    x2: totalWidth,
                    y2: y + rowHeight,
                    class: 'row-line',
                    append_to: $linesLayer,
                });
            }
        }

        // Date label containers
        gantt.$dateLabels = this._createElement({
            width: totalWidth,
            classes: 'date-labels',
            appendTo: this.$container,
        });

        gantt.$dateLabelsMajor = this._createElement({
            classes: 'date-labels-major',
            appendTo: gantt.$dateLabels,
        });

        gantt.$dateLabelsMinor = this._createElement({
            classes: 'date-labels-minor',
            appendTo: gantt.$dateLabels,
        });
    }

    /**
     * Calculate the grid height based on tasks
     * @private
     */
    _calculateGridHeight() {
        const opts = this.gantt.options;
        const headerHeight = opts.date_labels_minor_height + opts.date_labels_major_height + 10;

        return Math.max(
            headerHeight +
            opts.padding +
            (opts.bar_height + opts.padding) * this.gantt.tasks.length - 10,
            opts.container_height !== 'auto' ? opts.container_height : 0
        );
    }

    // =========================================================================
    // BUFFER-MANAGED RENDERING
    // =========================================================================

    /**
     * Render date labels for given dates (buffer-managed).
     * @param {Array<Temporal.Instant>} [dates] - Dates to render labels for.
     *   If omitted, uses all dates in the rendered range.
     */
    renderDateLabels(dates) {
        const gantt = this.gantt;
        let lastDateInfo = null;

        const instants = dates || this.getDates();

        // When rendering a subset (buffer delta), seed with the preceding
        // date's info so major_label correctly detects month/year boundaries
        // instead of emitting a label at every delta start.
        if (dates && instants.length > 0) {
            const prevPdt = toPlainDateTime(instants[0]).subtract(this.step.duration);
            const prevInstant = toInstant(prevPdt);
            lastDateInfo = this._getDateInfo(prevInstant, null);
        }

        for (const instant of instants) {
            const info = this._getDateInfo(instant, lastDateInfo);
            lastDateInfo = info;

            if (info.minorText) {
                const $el = this._createElement({
                    left: info.x,
                    top: info.minorY,
                    classes: 'label-minor date_' + info.formattedDate,
                    appendTo: gantt.$dateLabelsMinor,
                });
                $el.innerText = info.minorText;
                this._bufferedElements.push({ epochMs: instant.epochMilliseconds, el: $el });
            }

            if (info.majorText) {
                const $el = this._createElement({
                    left: info.x,
                    top: info.majorY,
                    classes: 'label-major',
                    appendTo: gantt.$dateLabelsMajor,
                });
                $el.innerText = info.majorText;
                this._bufferedElements.push({ epochMs: instant.epochMilliseconds, el: $el });
            }
        }
    }

    /**
     * Render vertical tick lines for given dates (buffer-managed).
     * @param {Array<Temporal.Instant>} dates - Step-aligned dates to render ticks for
     */
    renderTicks(dates) {
        if (this.gantt.options.lines === 'none' ||
            this.gantt.options.lines === 'horizontal') return;

        dates = dates || this.getDates();
        const headerHeight = this.gantt.options.date_labels_minor_height +
                            this.gantt.options.date_labels_major_height + 10;
        const tickHeight = this.gridHeight - headerHeight;

        for (const instant of dates) {
            let tickClass = 'tick';
            if (this.viewMode.thick_line && this.viewMode.thick_line(instant)) {
                tickClass += ' thick';
            }

            const tickX = this.chart.viewport.dateToX(instant);

            const el = createSVG('path', {
                d: `M ${tickX} ${headerHeight} v ${tickHeight}`,
                class: tickClass,
                append_to: this.layer,
            });
            this._bufferedElements.push({ epochMs: instant.epochMilliseconds, el });
        }
    }

    /**
     * Render holiday highlights within a date range (buffer-managed).
     * @param {Temporal.Instant} [startDate] - Range start (default: renderedRange.start)
     * @param {Temporal.Instant} [endDate] - Range end (default: renderedRange.end)
     * @private
     */
    _renderHolidays(startDate, endDate) {
        const gantt = this.gantt;
        if (!gantt.options.holidays) return;

        const rangeStart = startDate || this.chart.renderedRange.start;
        const rangeEnd = endDate || this.chart.renderedRange.end;

        const labels = new Map();
        const oneDay = Temporal.Duration.from({ days: 1 });
        const headerHeight = gantt.options.date_labels_minor_height +
                            gantt.options.date_labels_major_height + 10;

        for (const color in gantt.options.holidays) {
            let checkHighlight = gantt.options.holidays[color];

            if (checkHighlight === 'weekend') {
                checkHighlight = gantt.options.is_weekend ||
                    ((instant) => {
                        const pdt = toPlainDateTime(ensureInstant(instant));
                        return pdt.dayOfWeek === 6 || pdt.dayOfWeek === 7;
                    });
            }

            let extraFunc;

            if (typeof checkHighlight === 'object') {
                // Single named holiday object {date, name}
                if (checkHighlight.name && checkHighlight.date) {
                    const dateInstant = ensureInstant(checkHighlight.date + ' ');
                    labels.set(dateInstant.toString(), checkHighlight.name);
                    checkHighlight = (instant) =>
                        Temporal.Instant.compare(dateInstant, ensureInstant(instant)) === 0;
                } else if (Array.isArray(checkHighlight)) {
                    // Array of dates/objects
                    const f = checkHighlight.find((k) => typeof k === 'function');
                    if (f) extraFunc = f;

                    const holidayInstants = gantt.options.holidays[color]
                        .filter((k) => typeof k !== 'function')
                        .map((k) => {
                            if (k.name) {
                                const dateInstant = ensureInstant(k.date + ' ');
                                labels.set(dateInstant.toString(), k.name);
                                return dateInstant;
                            }
                            return ensureInstant(k + ' ');
                        });

                    checkHighlight = (instant) =>
                        holidayInstants.some((hi) =>
                            Temporal.Instant.compare(hi, ensureInstant(instant)) === 0);
                }
            }

            if (typeof checkHighlight !== 'function') continue;

            // Iterate through days in range
            let currentPdt = toPlainDateTime(rangeStart);
            const endPdt = toPlainDateTime(rangeEnd);

            while (Temporal.PlainDateTime.compare(currentPdt, endPdt) <= 0) {
                const d = toInstant(currentPdt);

                if (this._isIgnored(d)) {
                    currentPdt = currentPdt.add(oneDay);
                    continue;
                }

                if (checkHighlight(d) || (extraFunc && extraFunc(d))) {
                    const x = this.chart.viewport.dateToX(d);
                    const nextDay = add(d, 1, 'day');
                    const nextX = this.chart.viewport.dateToX(nextDay);
                    const width = nextX - x;
                    const height = this.gridHeight - headerHeight;
                    const dFormatted = format(d, 'YYYY-MM-DD', gantt.options.language)
                        .replace(' ', '_');

                    const labelText = labels.get(d.toString());
                    if (labelText) {
                        const labelEl = this._createElement({
                            classes: 'holiday-label label_' + dFormatted,
                            appendTo: gantt.$extras,
                        });
                        labelEl.textContent = labelText;
                        this._bufferedElements.push({ epochMs: d.epochMilliseconds, el: labelEl });
                    }

                    const rectEl = createSVG('rect', {
                        x: Math.round(x),
                        y: headerHeight,
                        width,
                        height,
                        class: 'holiday-highlight ' + dFormatted,
                        style: `fill: ${color};`,
                        append_to: this.layer,
                    });
                    this._bufferedElements.push({ epochMs: d.epochMilliseconds, el: rectEl });
                }

                currentPdt = currentPdt.add(oneDay);
            }
        }
    }

    /**
     * Ensure the hatch pattern for ignored regions exists in the SVG.
     * Called once per render cycle.
     */
    ensureHatchPattern() {
        if (this._hatchPatternAdded) return;
        this.layer.innerHTML += `<pattern id="diagonalHatch" patternUnits="userSpaceOnUse" width="4" height="4">
          <path d="M-1,1 l2,-2
                   M0,4 l4,-4
                   M3,5 l2,-2"
                style="stroke:grey; stroke-width:0.3" />
        </pattern>`;
        this._hatchPatternAdded = true;
    }

    /**
     * Render ignored regions within a date range (buffer-managed).
     * @param {Temporal.Instant} [startDate] - Range start (default: renderedRange.start)
     * @param {Temporal.Instant} [endDate] - Range end (default: renderedRange.end)
     * @private
     */
    _renderIgnoredRegions(startDate, endDate) {
        const gantt = this.gantt;

        const rangeStart = startDate || this.chart.renderedRange.start;
        const rangeEnd = endDate || this.chart.renderedRange.end;

        // Only reset ignored_positions on full render (no startDate arg)
        if (!startDate) {
            gantt.config.ignored_positions = [];
        }

        const headerHeight = gantt.options.date_labels_minor_height +
                            gantt.options.date_labels_major_height + 10;
        const height = (gantt.options.bar_height + gantt.options.padding) *
                       gantt.tasks.length;

        this.ensureHatchPattern();

        const oneDay = Temporal.Duration.from({ days: 1 });
        let currentPdt = toPlainDateTime(rangeStart);
        const endPdt = toPlainDateTime(rangeEnd);

        while (Temporal.PlainDateTime.compare(currentPdt, endPdt) <= 0) {
            const d = toInstant(currentPdt);

            if (!this._isIgnored(d)) {
                currentPdt = currentPdt.add(oneDay);
                continue;
            }

            const x = this.chart.viewport.dateToX(d);
            gantt.config.ignored_positions.push(x);

            // Calculate width based on one day's span in current view
            const nextDay = add(d, 1, 'day');
            const nextX = this.chart.viewport.dateToX(nextDay);
            const width = nextX - x;

            const el = createSVG('rect', {
                x,
                y: headerHeight,
                width,
                height,
                class: 'ignored-bar',
                style: 'fill: url(#diagonalHatch);',
                append_to: this.chart.$svg,
            });
            this._bufferedElements.push({ epochMs: d.epochMilliseconds, el });

            currentPdt = currentPdt.add(oneDay);
        }
    }

    /**
     * Render current date marker (static, not buffer-managed).
     * Must be called after renderBuffered so date labels exist for highlight.
     */
    renderCurrentDateMarker() {
        const gantt = this.gantt;
        const headerHeight = gantt.options.date_labels_minor_height +
                            gantt.options.date_labels_major_height + 10;

        const now = Temporal.Now.instant();

        // Check that today is within the rendered range
        if (Temporal.Instant.compare(now, this.chart.renderedRange.start) < 0 ||
            Temporal.Instant.compare(now, this.chart.renderedRange.end) > 0) {
            return;
        }

        const left = this.chart.viewport.dateToX(now);

        // Highlight the closest grid date label if it's in the DOM
        const res = this.getClosestGridDate();
        if (res) {
            const [, el] = res;
            if (el) el.classList.add('current-date-highlight');
        }

        // Store on chart for proper cleanup in chart.clear()
        this.chart.$current_highlight = this._createElement({
            top: headerHeight,
            left,
            height: this.gridHeight - headerHeight,
            classes: 'current-highlight',
            appendTo: this.$container,
        });

        this.chart.$current_ball_highlight = this._createElement({
            top: headerHeight - 6,
            left: left - 2.5,
            width: 6,
            height: 6,
            classes: 'current-ball-highlight',
            appendTo: gantt.$dateLabels,
        });
    }

    /**
     * Get the closest date element to now
     * @returns {[Temporal.Instant, Element] | null}
     */
    getClosestGridDate() {
        const gantt = this.gantt;
        const now = Temporal.Now.instant();

        if (Temporal.Instant.compare(now, this.chart.renderedRange.start) < 0 ||
            Temporal.Instant.compare(now, this.chart.renderedRange.end) > 0) {
            return null;
        }

        const dateFormat = this.viewMode.date_format || gantt.options.date_format;
        let current = now;
        let el = this.$container.querySelector(
            '.date_' + this._sanitize(format(current, dateFormat, gantt.options.language))
        );

        // Safety check to prevent infinite loop
        let c = 0;
        while (!el && c < this.step.interval) {
            current = add(current, -1, this.step.unit);
            el = this.$container.querySelector(
                '.date_' + this._sanitize(format(current, dateFormat, gantt.options.language))
            );
            c++;
        }

        const formattedDate = format(current, dateFormat, gantt.options.language);
        return [ensureInstant(formattedDate + ' '), el];
    }

    // =========================================================================
    // BUFFER LIFECYCLE
    // =========================================================================

    /**
     * Create all buffer-managed elements (ticks, labels, highlights) for a date range.
     * @param {Temporal.Instant} startDate
     * @param {Temporal.Instant} endDate
     */
    renderBuffered(startDate, endDate) {
        const dates = this.getDatesInRange(startDate, endDate);
        this.renderTicks(dates);
        this.renderDateLabels(dates);
        this._renderHolidays(startDate, endDate);
        this._renderIgnoredRegions(startDate, endDate);
    }

    /**
     * Remove all buffer-managed elements whose date falls outside the given range.
     * @param {Temporal.Instant} startDate
     * @param {Temporal.Instant} endDate
     */
    removeElementsOutsideBuffer(startDate, endDate) {
        const startMs = startDate.epochMilliseconds;
        const endMs = endDate.epochMilliseconds;

        this._bufferedElements = this._bufferedElements.filter(item => {
            if (item.epochMs < startMs || item.epochMs > endMs) {
                item.el.remove();
                return false;
            }
            return true;
        });

        // Rebuild ignored_positions from surviving elements
        this.gantt.config.ignored_positions = this._bufferedElements
            .filter(item => item.el.classList?.contains('ignored-bar'))
            .map(item => this.chart.viewport.dateToX(
                Temporal.Instant.fromEpochMilliseconds(item.epochMs)
            ));
    }

    /**
     * Remove all buffer-managed elements. Used on full re-render.
     */
    clearBufferedElements() {
        for (const item of this._bufferedElements) {
            item.el.remove();
        }
        this._bufferedElements = [];
        this._hatchPatternAdded = false;
    }

    /**
     * Check if a date is in the ignored list
     * @private
     */
    _isIgnored(instant) {
        const gantt = this.gantt;
        return gantt.config.ignored_dates.some(
            (k) => Temporal.Instant.compare(ensureInstant(k), instant) === 0
        ) || (gantt.config.ignored_function && gantt.config.ignored_function(instant));
    }

    /**
     * Sanitize string for use in CSS class names
     * @private
     */
    _sanitize(s) {
        return s.replaceAll(' ', '_').replaceAll(':', '_').replaceAll('.', '_');
    }

    /**
     * Bind hover events to holiday labels
     * Shows the label on hover with a short delay
     */
    bindHolidayLabels() {
        const $highlights = this.$container.querySelectorAll('.holiday-highlight');
        for (let h of $highlights) {
            const label = this.$container.querySelector(
                '.label_' + h.classList[1],
            );
            if (!label) continue;
            let timeout;
            h.onmouseenter = (e) => {
                timeout = setTimeout(() => {
                    label.classList.add('show');
                    label.style.left = (e.offsetX || e.layerX) + 'px';
                    label.style.top = (e.offsetY || e.layerY) + 'px';
                }, 300);
            };

            h.onmouseleave = () => {
                clearTimeout(timeout);
                label.classList.remove('show');
            };
        }
    }

    /**
     * Create an HTML element with positioning
     * @private
     */
    _createElement({ left, top, width, height, id, classes, appendTo, type }) {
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
