import { Temporal, ensureInstant, add } from './temporal_utils';

/**
 * Viewport - Coordinate authority for time↔pixel conversion and buffer policy
 *
 * Core coordinate state:
 *   - originDate: the instant that maps to x = offsetPx
 *   - offsetPx: pixel offset so content starts at a high x (avoids scrollLeft=0)
 *   - msPerPixel: the scale factor
 *
 * Buffer state (element lifecycle policy):
 *   - bufferedRange: the pixel range that should currently have DOM elements
 *   - bufferMargin: pixel margin on each side of the visible area
 *
 * Chart owns rendering policy (what range to render, scroll bounds).
 * Viewport owns coordinate conversion and buffer range decisions.
 * Grid is a consumer — it creates/removes elements on command.
 */
export default class Viewport {
    /**
     * @param {Object} options
     * @param {Temporal.Instant|string} options.originDate - The instant at x = offsetPx
     * @param {number} [options.offsetPx=10000] - Pixel offset for content start
     * @param {number} [options.columnWidth=45] - Pixels per step
     * @param {number} [options.stepInterval=1] - Number of units per step
     * @param {string} [options.stepUnit='day'] - Unit type (day, hour, etc.)
     */
    constructor(options = {}) {
        if (!options.originDate) {
            throw new Error('Viewport requires an originDate');
        }
        this.originDate = ensureInstant(options.originDate);
        this.offsetPx = options.offsetPx ?? 10000;

        this.columnWidth = options.columnWidth || 45;
        this.stepInterval = options.stepInterval || 1;
        this.stepUnit = options.stepUnit || 'day';

        // Buffer state
        this.bufferedRange = { startPx: null, endPx: null };
        this.bufferMargin = 0; // pixels, set via initBuffer()

        this._updateScale();
    }

    /**
     * Recalculate msPerPixel based on current scale settings
     * @private
     */
    _updateScale() {
        const baseInstant = Temporal.Instant.fromEpochMilliseconds(0);
        const endInstant = add(baseInstant, this.stepInterval, this.stepUnit);
        const msPerInterval = endInstant.epochMilliseconds - baseInstant.epochMilliseconds;
        this.msPerPixel = msPerInterval / this.columnWidth;
    }

    /**
     * Convert a date/instant to x coordinate
     * @param {Temporal.Instant|string} instant
     * @returns {number} x coordinate in pixels
     */
    dateToX(instant) {
        const inst = ensureInstant(instant);
        const msOffset = inst.epochMilliseconds - this.originDate.epochMilliseconds;
        return msOffset / this.msPerPixel + this.offsetPx;
    }

    /**
     * Convert x coordinate to date/instant
     * @param {number} x - x coordinate in pixels
     * @returns {Temporal.Instant}
     */
    xToDate(x) {
        const msOffset = (x - this.offsetPx) * this.msPerPixel;
        return Temporal.Instant.fromEpochMilliseconds(
            Math.round(this.originDate.epochMilliseconds + msOffset)
        );
    }

    /**
     * Convert a Duration to pixel width
     * @param {Temporal.Duration} duration
     * @returns {number} pixels
     */
    durationToPixels(duration) {
        const relativeTo = Temporal.Now.plainDateISO();
        const ms = duration.total({ unit: 'milliseconds', relativeTo });
        return ms / this.msPerPixel;
    }

    /**
     * Convert pixel width to Duration
     * @param {number} pixels
     * @returns {Temporal.Duration}
     */
    pixelsToDuration(pixels) {
        const ms = Math.round(pixels * this.msPerPixel);
        return Temporal.Duration.from({ milliseconds: ms });
    }

    /**
     * Set the origin date (instant at x = offsetPx)
     * @param {Temporal.Instant|string} instant
     */
    setOriginDate(instant) {
        this.originDate = ensureInstant(instant);
    }

    /**
     * Shift the origin date by a pixel delta
     * @param {number} deltaPixels - Positive = shift origin into the future
     * @returns {Temporal.Instant} The new origin date
     */
    shiftOriginDate(deltaPixels) {
        const deltaMs = deltaPixels * this.msPerPixel;
        this.originDate = Temporal.Instant.fromEpochMilliseconds(
            Math.round(this.originDate.epochMilliseconds + deltaMs)
        );
        return this.originDate;
    }

    /**
     * Update scale parameters
     * @param {number} columnWidth - Pixels per step
     * @param {number} [stepInterval] - Number of units per step
     * @param {string} [stepUnit] - Unit type (day, hour, etc.)
     */
    setScale(columnWidth, stepInterval, stepUnit) {
        this.columnWidth = columnWidth;
        if (stepInterval !== undefined) this.stepInterval = stepInterval;
        if (stepUnit !== undefined) this.stepUnit = stepUnit;
        this._updateScale();
    }

    /**
     * Calculate the pixel width for a given time range
     * @param {Temporal.Instant|string} start
     * @param {Temporal.Instant|string} end
     * @returns {number} width in pixels
     */
    rangeToPixels(start, end) {
        const startInst = ensureInstant(start);
        const endInst = ensureInstant(end);
        const msSpan = endInst.epochMilliseconds - startInst.epochMilliseconds;
        return msSpan / this.msPerPixel;
    }

    /**
     * Check if an instant falls within a pixel range (useful for visibility checks)
     * @param {Temporal.Instant|string} instant
     * @param {number} startX - Start x coordinate
     * @param {number} endX - End x coordinate
     * @returns {boolean}
     */
    isInRange(instant, startX, endX) {
        const x = this.dateToX(instant);
        return x >= startX && x <= endX;
    }

    // =========================================================================
    // BUFFER MANAGEMENT
    // =========================================================================

    /**
     * Initialize the buffer on first render.
     * Sets bufferMargin and computes the initial buffered pixel range.
     * @param {HTMLElement} $container - The scrollable container element
     */
    initBuffer($container) {
        const scrollLeft = $container.scrollLeft || 0;
        const clientWidth = $container.clientWidth || 0;
        this.bufferMargin = clientWidth * 2;
        this.bufferedRange = {
            startPx: Math.max(0, scrollLeft - this.bufferMargin),
            endPx: scrollLeft + clientWidth + this.bufferMargin,
        };
    }

    /**
     * Get the current buffered range as dates.
     * @returns {{ start: Temporal.Instant, end: Temporal.Instant }}
     */
    getBufferedRange() {
        return {
            start: this.xToDate(this.bufferedRange.startPx),
            end: this.xToDate(this.bufferedRange.endPx),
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
        if (this.bufferedRange.startPx === null) return true;

        const scrollLeft = $container.scrollLeft;
        const clientWidth = $container.clientWidth;
        const leftMargin = scrollLeft - this.bufferedRange.startPx;
        const rightMargin = this.bufferedRange.endPx - (scrollLeft + clientWidth);
        const threshold = clientWidth * 0.5;

        return leftMargin < threshold || rightMargin < threshold;
    }

    /**
     * Recompute the buffered range centered on the current scroll position.
     * Returns the old and new ranges so callers can compute deltas.
     * @param {HTMLElement} $container - The scrollable container element
     * @returns {{ oldRange: { startPx, endPx }, newRange: { startPx, endPx } } | null}
     *          null if no change needed
     */
    updateBuffer($container) {
        if (!this.needsBufferUpdate($container)) return null;

        const scrollLeft = $container.scrollLeft;
        const clientWidth = $container.clientWidth;
        const oldRange = { ...this.bufferedRange };

        this.bufferedRange = {
            startPx: Math.max(0, scrollLeft - this.bufferMargin),
            endPx: scrollLeft + clientWidth + this.bufferMargin,
        };

        return { oldRange, newRange: { ...this.bufferedRange } };
    }
}
