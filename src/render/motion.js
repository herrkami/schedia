// Damped spring, about 200 ms to settle with ~10% overshoot.
const STIFFNESS = 0.0012; // per ms²
const DAMPING = 0.0416; // per ms
const SETTLED_OFFSET_PX = 0.5;
const SETTLED_VELOCITY_PX_MS = 0.05;

/** One semi-implicit Euler step of `state` toward offset 0. */
export function springStep({ offset, velocity }, dtMs) {
    const next = velocity + (-STIFFNESS * offset - DAMPING * velocity) * dtMs;
    return { offset: offset + next * dtMs, velocity: next };
}

export function settled({ offset, velocity }) {
    return (
        Math.abs(offset) < SETTLED_OFFSET_PX &&
        Math.abs(velocity) < SETTLED_VELOCITY_PX_MS
    );
}
