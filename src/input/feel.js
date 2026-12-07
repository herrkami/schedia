export const RUBBER_REACH_PX = 120;
export const RUBBER_STIFFNESS = 0.55;

const MAX_STEP_PX = 1e5;
const MIN_STEP_PX = 1e-3;
const STEP_PRECISION_PX = 0.25;

/** The shown x for pointer `x` near snap point `snapX` with snap step `stepPx` (all px): sticky at `snapX`, free at the half-way points. */
export function magnetic(x, snapX, stepPx) {
    const t = (x - snapX) / stepPx;
    return snapX + stepPx * (t - Math.sin(2 * Math.PI * t) / (2 * Math.PI));
}

/** Damps an overshoot `d` past where the slack ends; approaches `RUBBER_REACH_PX` asymptotically. */
export function rubberBand(d) {
    const a = Math.abs(d);
    return (
        (Math.sign(d) * RUBBER_REACH_PX * RUBBER_STIFFNESS * a) /
        (RUBBER_REACH_PX + RUBBER_STIFFNESS * a)
    );
}

/**
 * The snap step in px at snap point `gx`, measured to its right;
 * `xToSnapped(px)` returns the snapped Instant. Infinity when nothing snaps.
 */
export function snapStepPx(xToSnapped, gx) {
    const snapPoint = xToSnapped(gx);
    const stays = (distance) => xToSnapped(gx + distance).equals(snapPoint);
    let hi = 1;
    while (stays(hi)) {
        if (hi >= MAX_STEP_PX) return Infinity;
        hi *= 2;
    }
    while (hi > MIN_STEP_PX && !stays(hi / 2)) hi /= 2;
    let lo = hi / 2;
    while (hi - lo > Math.min(STEP_PRECISION_PX, lo / 100)) {
        const mid = (lo + hi) / 2;
        if (stays(mid)) lo = mid;
        else hi = mid;
    }
    // Nearest snapping flips half-way to the next point.
    return hi + lo;
}
