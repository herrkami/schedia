export const RUBBER_REACH_PX = 120;
export const RUBBER_STIFFNESS = 0.55;

/** The shown x for pointer `x` near snap point `snapX` with snap step `stepPx` (all px): sticky at `snapX`, free at the half-way points. */
export function magnetic(x, snapX, stepPx) {
    const t = (x - snapX) / stepPx;
    return snapX + stepPx * (t - Math.sin(2 * Math.PI * t) / (2 * Math.PI));
}

/** Damps an overshoot `d` past where the slack ends; approaches `RUBBER_REACH_PX` asymptotically. */
export function rubber(d) {
    const a = Math.abs(d);
    return (
        (Math.sign(d) * RUBBER_REACH_PX * RUBBER_STIFFNESS * a) /
        (RUBBER_REACH_PX + RUBBER_STIFFNESS * a)
    );
}

/** The snap step in px at snap point `gx`; `xToSnapped(px)` returns the snapped Instant. */
export function snapStepPx(xToSnapped, gx) {
    const snapPoint = xToSnapped(gx);
    const stays = (distance) => xToSnapped(gx + distance).equals(snapPoint);
    let hi = 1;
    while (hi < 1e5 && stays(hi)) hi *= 2;
    let lo = hi / 2;
    while (hi - lo > 0.5) {
        const mid = (lo + hi) / 2;
        if (stays(mid)) lo = mid;
        else hi = mid;
    }
    // Nearest snapping flips half-way to the next point.
    return hi + lo;
}
