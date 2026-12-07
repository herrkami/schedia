export function scheduledStart(entry) {
    return entry.scheduled[0]?.start;
}

export function scheduledEnd(entry) {
    return entry.scheduled.at(-1)?.end;
}

/** First start and last end of the ScheduledSlots of one PlannedSlot. */
export function plannedSpan(entry, plannedId) {
    const scheduled = entry.scheduled.filter(
        (slice) => slice.planned === plannedId,
    );
    if (scheduled.length === 0) return undefined;
    return { start: scheduled[0].start, end: scheduled.at(-1).end };
}

/** Scheduled from an earliest limit on its first start or last end. */
export const isScheduledForward = (entry) =>
    entry.planned[0].start.earliest.length > 0 ||
    entry.planned.at(-1).end.earliest.length > 0;
