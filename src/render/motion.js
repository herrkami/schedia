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
