/**
 * Horizontal scroll speed in px per frame for a pointer at `pointerX` in a
 * container `width` wide: negative near the left edge, positive near the
 * right, growing linearly with the depth into the zone, 0 elsewhere.
 */
export function autoScrollSpeed(
    pointerX,
    width,
    zonePx = 40,
    maxPxPerFrame = 20,
) {
    if (pointerX < 0 || pointerX > width) return 0;
    if (pointerX < zonePx)
        return (-maxPxPerFrame * (zonePx - pointerX)) / zonePx;
    if (pointerX > width - zonePx)
        return (maxPxPerFrame * (pointerX - (width - zonePx))) / zonePx;
    return 0;
}

/** Scrolls `container` each frame while the pointer, given to `follow`, is in an edge zone. */
export default class AutoScroll {
    /**
     * @param {HTMLElement} container
     * @param {() => void} onScroll Called after each scroll step.
     */
    constructor(container, onScroll) {
        this.container = container;
        this.onScroll = onScroll;
        this._clientX = 0;
        this._frame = null;
    }

    /** Takes the pointer's position and starts the loop if it is in a zone. */
    follow(clientX) {
        this._clientX = clientX;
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
        return autoScrollSpeed(this._clientX - left, container.clientWidth);
    }

    /** @private */
    _schedule() {
        this._frame = requestAnimationFrame(() => {
            this._frame = null;
            const speed = this._speed();
            if (speed === 0) return;
            this.container.scrollLeft += speed;
            this.onScroll();
            // `onScroll` may have taken the pointer again and scheduled.
            if (this._frame === null) this._schedule();
        });
    }
}
