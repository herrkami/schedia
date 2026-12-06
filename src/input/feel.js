export const RUBBER_REACH_PX = 120;
export const RUBBER_C = 0.55;

/** The shown x for pointer `x` near snap point `g` with snap step `p` (all px): sticky at `g`, free at the half-way points. */
export function magnetic(x, g, p) {
    const t = (x - g) / p;
    return g + p * (t - Math.sin(2 * Math.PI * t) / (2 * Math.PI));
}

/** Damps an overshoot `d` past a limit; approaches `RUBBER_REACH_PX` asymptotically. */
export function rubber(d) {
    const a = Math.abs(d);
    return (
        (Math.sign(d) * RUBBER_REACH_PX * RUBBER_C * a) /
        (RUBBER_REACH_PX + RUBBER_C * a)
    );
}

/** The snap step in px at snap point `gx`; `xToSnapped(px)` returns the snapped Instant. */
export function snapPitchPx(xToSnapped, gx) {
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
    return 2 * hi;
}
