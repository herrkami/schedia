import { Temporal, ensureInstant, add } from '../time/temporal_utils';

/**
 * Viewport - Coordinate authority for time↔pixel conversion and buffer policy
 *
 * Core coordinate state:
 *   - anchorDate: the instant that maps to x = svgCenterPx
 *   - svgCenterPx: pixel position at SVG center (anchorDate maps here)
 *   - msPerPixel: the scale factor
 *
 * Buffer state (element lifecycle policy):
 *   - bufferStartPx / bufferEndPx: the pixel range that should currently have DOM elements
 *   - bufferMarginPx: pixel margin on each side of the visible area
 *
 * Chart owns rendering policy (what range to render, scroll bounds).
 * Viewport owns coordinate conversion and buffer range decisions.
 * Grid is a consumer — it creates/removes elements on command.
 */
export default class Viewport {
    /**
     * @param {Object} options
     * @param {Temporal.Instant|string} options.anchorDate - The instant at x = svgCenterPx
     * @param {number} [options.svgCenterPx=10000] - Pixel position at SVG center
     * @param {number} [options.columnWidthPx=45] - Pixels per step
     * @param {number} [options.stepInterval=1] - Number of units per step
     * @param {string} [options.stepUnit='day'] - Unit type (day, hour, etc.)
     */
    constructor(options = {}) {
        if (!options.anchorDate) {
            throw new Error('Viewport requires an anchorDate');
        }
        this.anchorDate = ensureInstant(options.anchorDate);
        this.svgCenterPx = options.svgCenterPx ?? 10000;

        this.columnWidthPx = options.columnWidthPx || 45;
        this.stepInterval = options.stepInterval || 1;
        this.stepUnit = options.stepUnit || 'day';

        // Buffer state
        this.bufferStartPx = null;
        this.bufferEndPx = null;
        this.bufferMarginPx = 0; // pixels, set via initBuffer()

        this._updateScale();
    }

    /**
     * Recalculate msPerPixel based on current scale settings
     * @private
     */
    _updateScale() {
        const baseInstant = Temporal.Instant.fromEpochMilliseconds(0);
        const endInstant = add(baseInstant, this.stepInterval, this.stepUnit);
        const msPerInterval =
            endInstant.epochMilliseconds - baseInstant.epochMilliseconds;
        this.msPerPixel = msPerInterval / this.columnWidthPx;
    }

    /**
     * Convert a date/instant to x coordinate
     * @param {Temporal.Instant|string} instant
     * @returns {number} x coordinate in pixels
     */
    dateToX(instant) {
        const inst = ensureInstant(instant);
        const msOffset =
            inst.epochMilliseconds - this.anchorDate.epochMilliseconds;
        return msOffset / this.msPerPixel + this.svgCenterPx;
    }

    /**
     * Convert x coordinate to date/instant
     * @param {number} x - x coordinate in pixels
     * @returns {Temporal.Instant}
     */
    xToDate(x) {
        const msOffset = (x - this.svgCenterPx) * this.msPerPixel;
        return Temporal.Instant.fromEpochMilliseconds(
            Math.round(this.anchorDate.epochMilliseconds + msOffset),
        );
    }

    /**
     * Convert a Duration to pixel width
     * @param {Temporal.Duration} duration
     * @returns {number} pixels
     */
    pxFromDuration(duration) {
        const relativeTo = Temporal.Now.plainDateISO();
        const ms = duration.total({ unit: 'milliseconds', relativeTo });
        return ms / this.msPerPixel;
    }

    /**
     * Convert pixel width to Duration
     * @param {number} pixels
     * @returns {Temporal.Duration}
     */
    durationFromPx(pixels) {
        const ms = Math.round(pixels * this.msPerPixel);
        return Temporal.Duration.from({ milliseconds: ms });
    }

    /**
     * Set the anchor date (instant at x = svgCenterPx)
     * @param {Temporal.Instant|string} instant
     */
    setAnchorDate(instant) {
        this.anchorDate = ensureInstant(instant);
    }

    /**
     * Update scale parameters
     * @param {number} columnWidthPx - Pixels per step
     * @param {number} [stepInterval] - Number of units per step
     * @param {string} [stepUnit] - Unit type (day, hour, etc.)
     */
    setScale(columnWidthPx, stepInterval, stepUnit) {
        this.columnWidthPx = columnWidthPx;
        if (stepInterval !== undefined) this.stepInterval = stepInterval;
        if (stepUnit !== undefined) this.stepUnit = stepUnit;
        this._updateScale();
    }

    /**
     * Calculate the pixel distance between two dates
     * @param {Temporal.Instant|string} dateA
     * @param {Temporal.Instant|string} dateB
     * @returns {number} Pixel distance (positive if dateB > dateA)
     */
    pxBetweenDates(dateA, dateB) {
        const instA = ensureInstant(dateA);
        const instB = ensureInstant(dateB);
        const msSpan = instB.epochMilliseconds - instA.epochMilliseconds;
        return msSpan / this.msPerPixel;
    }

    /**
     * Check if a date falls within a pixel range
     * @param {Temporal.Instant|string} date
     * @param {number} startPx - Start x coordinate
     * @param {number} endPx - End x coordinate
     * @returns {boolean}
     */
    isDateInPxRange(date, startPx, endPx) {
        const x = this.dateToX(date);
        return x >= startPx && x <= endPx;
    }

    /**
     * Get the total SVG width (fixed large value for scroll room)
     * @returns {number}
     */
    getSvgWidthPx() {
        return this.svgCenterPx * 2;
    }

    // =========================================================================
    // BUFFER MANAGEMENT
    // =========================================================================

    /**
     * Initialize the buffer on first render.
     * Sets bufferMarginPx and computes the initial buffered pixel range.
     * @param {HTMLElement} $container - The scrollable container element
     */
    initBuffer($container) {
        const scrollLeft = $container.scrollLeft || 0;
        const clientWidth = $container.clientWidth || 0;
        const svgWidth = this.getSvgWidthPx();
        this.bufferMarginPx = clientWidth * 2;
        this.bufferStartPx = Math.max(0, scrollLeft - this.bufferMarginPx);
        this.bufferEndPx = Math.min(
            svgWidth,
            scrollLeft + clientWidth + this.bufferMarginPx,
        );
    }

    /**
     * Get the current buffered range as dates.
     * @returns {{ startDate: Temporal.Instant, endDate: Temporal.Instant }}
     */
    getBufferDateRange() {
        return {
            startDate: this.xToDate(this.bufferStartPx),
            endDate: this.xToDate(this.bufferEndPx),
        };
    }

    /**
     * Check if the buffer needs updating based on current scroll position.
     * Triggers when the visible area has consumed too much of the margin
     * on either side (less than half a viewport of margin remaining).
     * @param {HTMLElement} $container - The scrollable container element
     * @returns {boolean}
     */
    needsBufferUpdate($container) {
        if (this.bufferStartPx === null) return true;

        const scrollLeft = $container.scrollLeft;
        const clientWidth = $container.clientWidth;
        const leftMargin = scrollLeft - this.bufferStartPx;
        const rightMargin = this.bufferEndPx - (scrollLeft + clientWidth);
        const threshold = clientWidth * 0.5;

        return leftMargin < threshold || rightMargin < threshold;
    }

    /**
     * Recompute the buffered range centered on the current scroll position.
     * Returns the old and new ranges so callers can compute deltas.
     * @param {HTMLElement} $container - The scrollable container element
     * @returns {{ oldRange: { startPx, endPx }, newRange: { startPx, endPx } }}
     */
    updateBufferRange($container) {
        const scrollLeft = $container.scrollLeft;
        const clientWidth = $container.clientWidth;
        const svgWidth = this.getSvgWidthPx();
        const oldRange = {
            startPx: this.bufferStartPx,
            endPx: this.bufferEndPx,
        };

        this.bufferStartPx = Math.max(0, scrollLeft - this.bufferMarginPx);
        this.bufferEndPx = Math.min(
            svgWidth,
            scrollLeft + clientWidth + this.bufferMarginPx,
        );

        return {
            oldRange,
            newRange: { startPx: this.bufferStartPx, endPx: this.bufferEndPx },
        };
    }
}
