import { Temporal, add } from '../time/temporal_utils';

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
const MIN_SIDE_PX = 10000;

export default class Viewport {
    /**
     * @param {Object} options
     * @param {Temporal.Instant} options.anchorDate - The instant at x = svgCenterPx
     * @param {number} [options.svgCenterPx=10000] - Pixel position at SVG center
     * @param {number} [options.columnWidthPx=45] - Pixels per step
     * @param {number} [options.stepInterval=1] - Number of units per step
     * @param {string} [options.stepUnit='day'] - Unit type (day, hour, etc.)
     */
    constructor(options = {}) {
        if (!options.anchorDate) {
            throw new Error('Viewport requires an anchorDate');
        }
        this.anchorDate = options.anchorDate;
        this.svgCenterPx = options.svgCenterPx ?? MIN_SIDE_PX;
        this.svgWidthPx = this.svgCenterPx * 2;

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
        // UTC: a nominal fixed-length step, independent of the chart's zone
        const endInstant = add(
            baseInstant,
            this.stepInterval,
            this.stepUnit,
            'UTC',
        );
        const msPerInterval =
            endInstant.epochMilliseconds - baseInstant.epochMilliseconds;
        this.msPerPixel = msPerInterval / this.columnWidthPx;
    }

    /**
     * Convert a date/instant to x coordinate
     * @param {Temporal.Instant} instant
     * @returns {number} x coordinate in pixels
     */
    dateToX(instant) {
        const msOffset =
            instant.epochMilliseconds - this.anchorDate.epochMilliseconds;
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
     * Set the anchor date (instant at x = svgCenterPx)
     * @param {Temporal.Instant} instant
     */
    setAnchorDate(instant) {
        this.anchorDate = instant;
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
     * Size the SVG so that start and end lie at least marginPx inside it,
     * with at least MIN_SIDE_PX on each side of the anchor.
     * @param {Temporal.Instant} start
     * @param {Temporal.Instant} end
     * @param {number} marginPx
     */
    fitRange(start, end, marginPx) {
        const offsetPx = (instant) =>
            (instant.epochMilliseconds - this.anchorDate.epochMilliseconds) /
            this.msPerPixel;
        const leftPx = Math.max(MIN_SIDE_PX, marginPx - offsetPx(start));
        const rightPx = Math.max(MIN_SIDE_PX, marginPx + offsetPx(end));
        this.svgCenterPx = Math.ceil(leftPx);
        this.svgWidthPx = this.svgCenterPx + Math.ceil(rightPx);
    }

    /**
     * Whether start and end lie at least marginPx inside the SVG.
     * @returns {boolean}
     */
    covers(start, end, marginPx) {
        return (
            this.dateToX(start) >= marginPx &&
            this.dateToX(end) <= this.svgWidthPx - marginPx
        );
    }

    /** @returns {number} */
    getSvgWidthPx() {
        return this.svgWidthPx;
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
