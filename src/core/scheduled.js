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

/**
 * Has the limits the Scheduler places it by: a group an earliest start and
 * an end limit, any other entry an earliest limit or a latest end.
 */
export function isPlaceable(entry) {
    const { start } = entry.planned[0];
    const { end } = entry.planned.at(-1);
    if (entry.kind === 'group')
        return (
            start.earliest.length > 0 &&
            end.earliest.length + end.latest.length > 0
        );
    return isScheduledForward(entry) || end.latest.length > 0;
}
