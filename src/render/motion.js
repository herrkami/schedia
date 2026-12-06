// Damped spring, about 200 ms to settle with ~10% overshoot.
const SPRING_STIFFNESS = 0.0018; // per ms²
const SPRING_DAMPING = 0.0509; // per ms
const MAX_STEP_MS = 32; // keeps the explicit step stable after a stalled frame
const SETTLED_OFFSET_PX = 0.5;
const SETTLED_VELOCITY_PX_MS = 0.05;

/** One semi-implicit Euler step of `state` toward offset 0. */
export function springStep({ offset, velocity }, frameMs) {
    const dtMs = Math.min(frameMs, MAX_STEP_MS);
    const next =
        velocity +
        (-SPRING_STIFFNESS * offset - SPRING_DAMPING * velocity) * dtMs;
    return { offset: offset + next * dtMs, velocity: next };
}

export function springSettled({ offset, velocity }) {
    return (
        Math.abs(offset) < SETTLED_OFFSET_PX &&
        Math.abs(velocity) < SETTLED_VELOCITY_PX_MS
    );
}
