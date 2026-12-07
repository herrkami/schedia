// Damped spring, about 200 ms to settle with ~10% overshoot.
const SPRING_STIFFNESS = 0.0018; // per ms²
const SPRING_DAMPING = 0.0509; // per ms
const SUBSTEP_MS = 16; // the explicit step diverges beyond ~24 ms
const MAX_FRAME_MS = 100; // a stalled tab does not spin
const SETTLED_OFFSET_PX = 0.5;
const SETTLED_VELOCITY_PX_MS = 0.05;

/** Advances `state` toward offset 0 by `frameMs`, in semi-implicit Euler substeps. */
export function springStep(state, frameMs) {
    let { offset, velocity } = state;
    for (let left = Math.min(frameMs, MAX_FRAME_MS); left > 0;) {
        const dtMs = Math.min(left, SUBSTEP_MS);
        velocity +=
            (-SPRING_STIFFNESS * offset - SPRING_DAMPING * velocity) * dtMs;
        offset += velocity * dtMs;
        left -= dtMs;
    }
    return { offset, velocity };
}

export function springSettled({ offset, velocity }) {
    return (
        Math.abs(offset) < SETTLED_OFFSET_PX &&
        Math.abs(velocity) < SETTLED_VELOCITY_PX_MS
    );
}

/** Drag feel from the facade options; reduced motion steps, and stepping never glides. */
export function motionOptions(options, reducedMotion) {
    const snap = reducedMotion ? 'step' : options.drag_snap;
    return {
        snap,
        rubber: options.drag_rubber,
        glide: snap !== 'step' && options.glide,
    };
}

const FIRST_FRAME_MS = 16;
const OFFSET_KEYS = ['start', 'end', 'progress'];

/**
 * Draws bars at offsets from their place: held while dragged, sprung back
 * to zero on release or glide. Its animation frame loop runs only while
 * some offset springs.
 */
export class Motion {
    constructor(chart) {
        this.chart = chart;
        this._moving = new Map();
        this._frame = null;
        this._lastMs = null;
    }

    get running() {
        return this._frame !== null;
    }

    /** Shows `offsets` at once; they stay until the next call. */
    set(id, offsets) {
        this._begin(id, offsets, false);
    }

    /** Shows `from` and springs it to zero. */
    glide(id, from) {
        this._begin(id, from, true);
    }

    /** Springs what `id` shows now to zero. */
    release(id) {
        const moving = this._moving.get(id);
        if (!moving) return;
        moving.springing = true;
        this._startLoop();
    }

    /**
     * Drops all offsets and the loop without drawing.
     * @returns {string[]} the ids whose bars still show an offset
     */
    cancel() {
        const ids = [...this._moving.keys()];
        for (const id of ids) {
            this.chart.bars?.get(id)?.clearOffset();
        }
        this._moving.clear();
        this._stopLoop();
        return ids;
    }

    _begin(id, offsets, springing) {
        const springs = Object.fromEntries(
            OFFSET_KEYS.map((name) => [
                name,
                { offset: offsets[name] ?? 0, velocity: 0 },
            ]),
        );
        this._moving.set(id, { springs, springing });
        this._draw(id);
        if (OFFSET_KEYS.every((name) => springs[name].offset === 0))
            this._moving.delete(id);
        if (springing && this._moving.has(id)) this._startLoop();
    }

    _draw(id) {
        const moving = this._moving.get(id);
        const bar = this.chart.bars.get(id);
        if (!bar) {
            this._moving.delete(id);
            return;
        }
        const offsets = Object.fromEntries(
            OFFSET_KEYS.map((name) => [name, moving.springs[name].offset]),
        );
        bar.showOffset(offsets);
    }

    _startLoop() {
        if (this._frame !== null) return;
        this._frame = requestAnimationFrame((nowMs) => this._tick(nowMs));
    }

    _stopLoop() {
        if (this._frame !== null) cancelAnimationFrame(this._frame);
        this._frame = null;
        this._lastMs = null;
    }

    _tick(nowMs) {
        const frameMs =
            this._lastMs === null ? FIRST_FRAME_MS : nowMs - this._lastMs;
        this._lastMs = nowMs;
        this._frame = null;
        for (const [id, moving] of [...this._moving]) {
            if (!moving.springing) continue;
            let settled = true;
            for (const name of OFFSET_KEYS) {
                const next = springStep(moving.springs[name], frameMs);
                moving.springs[name] = next;
                settled &&= springSettled(next);
            }
            if (settled) {
                for (const name of OFFSET_KEYS)
                    moving.springs[name] = { offset: 0, velocity: 0 };
                this._draw(id);
                this._moving.delete(id);
            } else this._draw(id);
        }
        if ([...this._moving.values()].some((moving) => moving.springing))
            this._frame = requestAnimationFrame((ms) => this._tick(ms));
        else this._lastMs = null;
    }
}
