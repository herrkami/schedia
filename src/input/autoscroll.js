/**
 * Horizontal scroll speed in px per frame for a pointer at `containerX` in a
 * container `width` wide: negative near the left side, positive near the
 * right, growing linearly with the depth into the zone and staying at the
 * maximum beyond the side, 0 elsewhere.
 */
export function autoScrollSpeed(
    containerX,
    width,
    zonePx = 40,
    maxPxPerFrame = 20,
) {
    const depthLeft = Math.min(1, (zonePx - containerX) / zonePx);
    if (depthLeft > 0) return -maxPxPerFrame * depthLeft;
    const depthRight = Math.min(1, (containerX - (width - zonePx)) / zonePx);
    return depthRight > 0 ? maxPxPerFrame * depthRight : 0;
}

/**
 * Scrolls `container` each frame while the pointer, given to `follow`, is in
 * a side zone, at least 1 px a step; stops at the end of the scroll range.
 */
export default class AutoScroll {
    /**
     * @param {HTMLElement} container
     * @param {() => void} onStep Called after each step that scrolled.
     */
    constructor(container, onStep) {
        this.container = container;
        this.onStep = onStep;
        this.clientX = 0;
        this._frame = null;
    }

    /** Takes the pointer's position and starts the loop if it is in a zone. */
    follow(clientX) {
        this.clientX = clientX;
        if (this._frame === null && this._speed() !== 0) this._schedule();
    }

    stop() {
        if (this._frame !== null) cancelAnimationFrame(this._frame);
        this._frame = null;
    }

    /** @private */
    _speed() {
        const { container } = this;
        const left = container.getBoundingClientRect().left;
        // A container without layout has nothing to scroll.
        if (!container.clientWidth) return 0;
        return autoScrollSpeed(this.clientX - left, container.clientWidth);
    }

    /** @private */
    _schedule() {
        this._frame = requestAnimationFrame(() => {
            this._frame = null;
            const speed = this._speed();
            if (speed === 0) return;
            const { container } = this;
            const before = container.scrollLeft;
            container.scrollLeft +=
                Math.sign(speed) * Math.max(1, Math.abs(speed));
            if (container.scrollLeft === before) return;
            this.onStep();
            // `onStep` may have taken the pointer again and scheduled.
            if (this._frame === null) this._schedule();
        });
    }
}
