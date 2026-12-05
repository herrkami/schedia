/** Rects for Intervals; those narrower than 1 px at the current zoom are skipped. */
export function shadeRects(intervals, dateToX) {
    const rects = [];
    for (const { start, end } of intervals) {
        const x = dateToX(start);
        const width = dateToX(end) - x;
        if (width >= 1) rects.push({ x, width, start });
    }
    return rects;
}

/** Highlight options with their TimeSets; unknown ids are dropped. `index` is the position in the option. */
export function resolveHighlights(highlights, timeSets) {
    const resolved = [];
    (highlights ?? []).forEach(({ timeSet, color, label }, index) => {
        const set = timeSets?.get(timeSet);
        if (set) resolved.push({ index, timeSet: set, color, label });
    });
    return resolved;
}

/** Whether a tracked element lies wholly outside [fromMs, toMs]; `endMs` is optional (point elements). */
export function isOutsideRange({ epochMs, endMs = epochMs }, fromMs, toMs) {
    return endMs < fromMs || epochMs > toMs;
}

/** The range to re-render so [fromMs, toMs] and every touching or overlapping shade are covered once. */
export function mergedShadeRange(shades, fromMs, toMs) {
    let from = fromMs;
    let to = toMs;
    for (const { epochMs, endMs } of shades) {
        if (endMs < fromMs || epochMs > toMs) continue;
        from = Math.min(from, epochMs);
        to = Math.max(to, endMs);
    }
    return { from, to };
}
