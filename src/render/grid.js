import {
    ensureInstant,
    toPlainDateTime,
    toInstant,
    Temporal,
    parseDuration,
    add,
    format,
} from '../time/temporal_utils';
import { TimeSet } from '../time/time_set';
import { $, createSVG } from './svg_utils';
import {
    isOutsideRange,
    mergedShadeRange,
    resolveHighlights,
    shadeRects,
} from './shades';

/**
 * Grid - Manages grid rendering for the Gantt chart
 *
 * Responsibilities:
 * - Grid background, rows, and tick lines
 * - Date label containers and positioning
 * - Unavailable time and highlight shades
 * - Current date marker
 *
 * Grid receives explicit date ranges from Chart and renders elements.
 * It does not know about buffer policy — that's Chart/Viewport's concern.
 */
export default class Grid {
    /**
     * @param {Chart} chart - Owns the viewport, options and config
     */
    constructor(chart) {
        this.chart = chart;
        this.core = chart.core;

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

        // Tracked elements for lifecycle management
        this._elements = []; // { epochMs, endMs?, shadeKind?, el }; endMs and shadeKind only on shades
        this._highlightLabels = new Map(); // highlight index -> label element
    }

    /**
     * Update step configuration from view mode
     * @param {Object} viewMode - View mode object from view_modes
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

        this.step.columnWidth =
            viewMode.column_width || this.chart.options.column_width || 45;
        this.step.duration = duration;
        this.viewMode = viewMode;

        // Set up label format functions
        this._setupLabelFormats(viewMode);
    }

    /**
     * Set up label format functions from view mode
     * @private
     */
    _setupLabelFormats(viewMode) {
        const { timeZone } = this.chart;
        const lang = this.chart.options.language;

        let major = viewMode.major_label;
        let minor = viewMode.minor_label;

        if (!major) {
            this.labelFormat.major = () => '';
        } else if (typeof major === 'string') {
            this.labelFormat.major = (instant, _lastInstant) =>
                format(instant, major, lang, timeZone);
        } else {
            this.labelFormat.major = (instant, lastInstant) =>
                major(instant, lastInstant, lang, timeZone);
        }

        if (!minor) {
            this.labelFormat.minor = () => '';
        } else if (typeof minor === 'string') {
            this.labelFormat.minor = (instant, _lastInstant) =>
                format(instant, minor, lang, timeZone);
        } else {
            this.labelFormat.minor = (instant, lastInstant) =>
                minor(instant, lastInstant, lang, timeZone);
        }
    }

    /**
     * Generate step-aligned dates within a specific date range.
     * Dates are aligned to step boundaries relative to viewport.anchorDate.
     * @param {Temporal.Instant} startDate
     * @param {Temporal.Instant} endDate
     * @returns {Array<Temporal.Instant>}
     */
    getDatesInRange(startDate, endDate) {
        const anchorDate = this.chart.viewport.anchorDate;
        const stepDuration = this.step.duration;
        const unitKey = this.step.unit + 's'; // days, hours, months, years, minutes

        const { timeZone } = this.chart;
        const anchorPdt = toPlainDateTime(anchorDate, timeZone);
        const endPdt = toPlainDateTime(endDate, timeZone);

        // Calculate how many steps from anchor to start (can be negative)
        // Use the duration's total to get approximate step count
        const msBetween =
            startDate.epochMilliseconds - anchorDate.epochMilliseconds;
        const msPerStep = stepDuration.total({
            unit: 'milliseconds',
            relativeTo: anchorPdt,
        });
        const stepsFromAnchor = Math.floor(msBetween / msPerStep);

        // Jump to approximate position, one step back to ensure we don't miss boundary dates
        let curPdt = anchorPdt;
        const skipSteps = stepsFromAnchor - 1;
        if (skipSteps !== 0) {
            curPdt = curPdt.add({ [unitKey]: skipSteps * this.step.interval });
        }

        const dates = [];
        const startMs = startDate.epochMilliseconds;

        while (Temporal.PlainDateTime.compare(curPdt, endPdt) <= 0) {
            const instant = toInstant(curPdt, timeZone);
            if (instant.epochMilliseconds >= startMs) {
                dates.push(instant);
            }
            curPdt = curPdt.add(stepDuration);
        }

        return dates;
    }

    /**
     * Get info for a single date
     * @private
     */
    _getDateInfo(instant, lastDateInfo) {
        const lastInstant = lastDateInfo ? lastDateInfo.instant : null;

        const x = this.chart.viewport.dateToX(instant);

        const dateFormat =
            this.viewMode.date_format || this.chart.options.date_format;

        return {
            instant,
            formattedDate: this._sanitize(
                format(
                    instant,
                    dateFormat,
                    this.chart.options.language,
                    this.chart.timeZone,
                ),
            ),
            columnWidth: this.step.columnWidth,
            x,
            majorText: this.labelFormat.major(instant, lastInstant),
            minorText: this.labelFormat.minor(instant, lastInstant),
            majorY: 17,
            minorY: this.chart.options.date_labels_major_height + 5,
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

        const chart = this.chart;
        const opts = chart.options;
        const totalWidth = this.chart.viewport.getSvgWidthPx();
        const gridHeight = this._calculateGridHeight();
        const headerHeight =
            opts.date_labels_minor_height + opts.date_labels_major_height + 10;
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
        chart.$dateLabels = this._createElement({
            width: totalWidth,
            classes: 'date-labels',
            appendTo: this.$container,
        });

        chart.$dateLabelsMajor = this._createElement({
            classes: 'date-labels-major',
            appendTo: chart.$dateLabels,
        });

        chart.$dateLabelsMinor = this._createElement({
            classes: 'date-labels-minor',
            appendTo: chart.$dateLabels,
        });
    }

    /**
     * Calculate the grid height from the number of entries
     * @private
     */
    _calculateGridHeight() {
        const opts = this.chart.options;
        const headerHeight =
            opts.date_labels_minor_height + opts.date_labels_major_height + 10;

        return Math.max(
            headerHeight +
                opts.padding +
                (opts.bar_height + opts.padding) *
                    this.core.state.entries.length -
                10,
            opts.container_height !== 'auto' ? opts.container_height : 0,
        );
    }

    // =========================================================================
    // DATE-RANGE RENDERING
    // =========================================================================

    /**
     * Render date labels for given dates.
     * @param {Array<Temporal.Instant>} dates - Dates to render labels for
     */
    renderDateLabels(dates) {
        const chart = this.chart;
        let lastDateInfo = null;

        // When rendering a partial range, seed with the preceding date's info
        // so major_label correctly detects month/year boundaries instead of
        // emitting a label at every range start.
        if (dates && dates.length > 0) {
            const { timeZone } = chart;
            const prevPdt = toPlainDateTime(dates[0], timeZone).subtract(
                this.step.duration,
            );
            const prevInstant = toInstant(prevPdt, timeZone);
            lastDateInfo = this._getDateInfo(prevInstant, null);
        }

        for (const instant of dates) {
            const info = this._getDateInfo(instant, lastDateInfo);
            lastDateInfo = info;

            if (info.minorText) {
                const $el = this._createElement({
                    left: info.x,
                    top: info.minorY,
                    classes: 'label-minor date_' + info.formattedDate,
                    appendTo: chart.$dateLabelsMinor,
                });
                $el.innerText = info.minorText;
                this._elements.push({
                    epochMs: instant.epochMilliseconds,
                    el: $el,
                });
            }

            if (info.majorText) {
                const $el = this._createElement({
                    left: info.x,
                    top: info.majorY,
                    classes: 'label-major',
                    appendTo: chart.$dateLabelsMajor,
                });
                $el.innerText = info.majorText;
                this._elements.push({
                    epochMs: instant.epochMilliseconds,
                    el: $el,
                });
            }
        }
    }

    /**
     * Render vertical tick lines for given dates.
     * @param {Array<Temporal.Instant>} dates - Step-aligned dates to render ticks for
     */
    renderTicks(dates) {
        if (
            this.chart.options.lines === 'none' ||
            this.chart.options.lines === 'horizontal'
        )
            return;

        const headerHeight =
            this.chart.options.date_labels_minor_height +
            this.chart.options.date_labels_major_height +
            10;
        const tickHeight = this.gridHeight - headerHeight;

        for (const instant of dates) {
            let tickClass = 'tick';
            if (
                this.viewMode.thick_line &&
                this.viewMode.thick_line(instant, this.chart.timeZone)
            ) {
                tickClass += ' thick';
            }

            const tickX = this.chart.viewport.dateToX(instant);

            const el = createSVG('path', {
                d: `M ${tickX} ${headerHeight} v ${tickHeight}`,
                class: tickClass,
                append_to: this.layer,
            });
            this._elements.push({ epochMs: instant.epochMilliseconds, el });
        }
    }

    /** Grid body below the header, as tall as the grid. */
    _shadeBand() {
        const { options } = this.chart;
        const y =
            options.date_labels_minor_height +
            options.date_labels_major_height +
            10;
        return { y, height: this.gridHeight - y };
    }

    /**
     * Draw the shades of one kind over a range. Existing shades of that kind
     * touching the range are replaced together with it, so none stack.
     */
    _renderShades(
        kind,
        timeSet,
        startDate,
        endDate,
        { classes, fill, highlightIndex },
    ) {
        const sameKind = this._elements.filter(
            (item) => item.shadeKind === kind,
        );
        const { from, to } = mergedShadeRange(
            sameKind,
            startDate.epochMilliseconds,
            endDate.epochMilliseconds,
        );
        this._elements = this._elements.filter((item) => {
            const stale =
                item.shadeKind === kind && !isOutsideRange(item, from, to);
            if (stale) item.el.remove();
            return !stale;
        });

        const { y, height } = this._shadeBand();
        const dateToX = (instant) => this.chart.viewport.dateToX(instant);
        const intervals = timeSet.intervals(
            Temporal.Instant.fromEpochMilliseconds(from),
            Temporal.Instant.fromEpochMilliseconds(to),
        );
        for (const interval of intervals) {
            const [rect] = shadeRects([interval], dateToX);
            if (!rect) continue;
            const el = createSVG('rect', {
                x: rect.x,
                y,
                width: rect.width,
                height,
                class: classes,
                style: fill ? `fill: ${fill};` : '',
                append_to: this.layer,
            });
            if (highlightIndex !== undefined)
                el.dataset.highlightIndex = highlightIndex;
            this._elements.push({
                epochMs: interval.start.epochMilliseconds,
                endMs: interval.end.epochMilliseconds,
                shadeKind: kind,
                el,
            });
        }
    }

    /**
     * Shade the complement of availability within a range.
     * @param {Temporal.Instant} startDate
     * @param {Temporal.Instant} endDate
     * @private
     */
    _renderUnavailable(startDate, endDate) {
        this._renderShades(
            'unavailable',
            TimeSet.always.difference(this.core.state.availability),
            startDate,
            endDate,
            { classes: 'unavailable-shade' },
        );
    }

    /**
     * Shade each highlight's TimeSet within a range.
     * @param {Temporal.Instant} startDate
     * @param {Temporal.Instant} endDate
     * @private
     */
    _renderHighlights(startDate, endDate) {
        const { timeSets } = this.core.state;
        const { highlights } = this.chart.options;
        for (const { index, timeSet, color, label } of resolveHighlights(
            highlights,
            timeSets,
        )) {
            if (label) this._ensureHighlightLabel(index, label);
            this._renderShades(
                'highlight' + index,
                timeSet,
                startDate,
                endDate,
                {
                    classes: 'highlight-shade',
                    fill: color,
                    highlightIndex: index,
                },
            );
        }
    }

    _ensureHighlightLabel(index, text) {
        if (this._highlightLabels.has(index)) return;
        const el = this._createElement({
            classes: 'highlight-label',
            appendTo: this.chart.$extras,
        });
        el.textContent = text;
        this._highlightLabels.set(index, el);
    }

    /**
     * Render current date marker.
     * Must be called after renderRange so date labels exist for highlight.
     */
    renderCurrentDateMarker() {
        const chart = this.chart;
        const headerHeight =
            chart.options.date_labels_minor_height +
            chart.options.date_labels_major_height +
            10;

        const now = this.core.now();

        // Check against date limits if they exist
        const { minDate, maxDate } = this.chart.dateLimits;
        if (minDate && Temporal.Instant.compare(now, minDate) < 0) {
            return;
        }
        if (maxDate && Temporal.Instant.compare(now, maxDate) > 0) {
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

        this._createElement({
            classes: 'now-label',
            appendTo: this.chart.$current_highlight,
        }).textContent = 'now';

        this.chart.$current_ball_highlight = this._createElement({
            top: headerHeight - 6,
            left: left - 2.5,
            width: 6,
            height: 6,
            classes: 'current-ball-highlight',
            appendTo: chart.$dateLabels,
        });
    }

    /**
     * Get the closest date element to now
     * @returns {[Temporal.Instant, Element] | null}
     */
    getClosestGridDate() {
        const chart = this.chart;
        const { timeZone } = chart;
        const now = this.core.now();

        // Check against date limits if they exist
        const { minDate, maxDate } = this.chart.dateLimits;
        if (minDate && Temporal.Instant.compare(now, minDate) < 0) {
            return null;
        }
        if (maxDate && Temporal.Instant.compare(now, maxDate) > 0) {
            return null;
        }

        const dateFormat =
            this.viewMode.date_format || chart.options.date_format;
        let current = now;
        let el = this.$container.querySelector(
            '.date_' +
                this._sanitize(
                    format(
                        current,
                        dateFormat,
                        chart.options.language,
                        timeZone,
                    ),
                ),
        );

        // Safety check to prevent infinite loop
        let c = 0;
        while (!el && c < this.step.interval) {
            current = add(current, -1, this.step.unit, timeZone);
            el = this.$container.querySelector(
                '.date_' +
                    this._sanitize(
                        format(
                            current,
                            dateFormat,
                            chart.options.language,
                            timeZone,
                        ),
                    ),
            );
            c++;
        }

        const formattedDate = format(
            current,
            dateFormat,
            chart.options.language,
            timeZone,
        );
        return [ensureInstant(formattedDate, timeZone), el];
    }

    // =========================================================================
    // ELEMENT LIFECYCLE
    // =========================================================================

    /**
     * Create all elements (ticks, labels, highlights) for a date range.
     * @param {Temporal.Instant} startDate
     * @param {Temporal.Instant} endDate
     */
    renderRange(startDate, endDate) {
        const dates = this.getDatesInRange(startDate, endDate);
        this.renderTicks(dates);
        this.renderDateLabels(dates);
        this._renderUnavailable(startDate, endDate);
        this._renderHighlights(startDate, endDate);
    }

    /**
     * Remove all elements whose date falls outside the given range.
     * @param {Temporal.Instant} startDate
     * @param {Temporal.Instant} endDate
     */
    removeElementsOutsideDates(startDate, endDate) {
        const startMs = startDate.epochMilliseconds;
        const endMs = endDate.epochMilliseconds;

        this._elements = this._elements.filter((item) => {
            if (isOutsideRange(item, startMs, endMs)) {
                item.el.remove();
                return false;
            }
            return true;
        });
    }

    /**
     * Remove all elements. Used on full re-render.
     */
    clearElements() {
        for (const item of this._elements) {
            item.el.remove();
        }
        this._elements = [];
        for (const el of this._highlightLabels.values()) el.remove();
        this._highlightLabels.clear();
    }

    /**
     * Sanitize string for use in CSS class names
     * @private
     */
    _sanitize(s) {
        return s.replaceAll(' ', '_').replaceAll(':', '_').replaceAll('.', '_');
    }

    /**
     * Bind hover events to highlight shades
     * Shows the highlight's label on hover with a short delay
     */
    bindHighlightLabels() {
        for (const shade of this.$container.querySelectorAll(
            '.highlight-shade',
        )) {
            const label = this._highlightLabels.get(
                Number(shade.dataset.highlightIndex),
            );
            if (!label) continue;
            let timeout;
            shade.onmouseenter = (e) => {
                timeout = setTimeout(() => {
                    label.classList.add('show');
                    label.style.left = (e.offsetX || e.layerX) + 'px';
                    label.style.top = (e.offsetY || e.layerY) + 'px';
                }, 300);
            };

            shade.onmouseleave = () => {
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
