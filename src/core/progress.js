import {
    Temporal,
    durationNanoseconds,
    exactDuration,
    isExactDuration,
    nanosecondsToDuration,
} from '../time/temporal_utils.js';

const PROGRESS_SCALE = 1_000_000n;
const FULL_PROGRESS = 100n * PROGRESS_SCALE;
const NONE = new Temporal.Duration();

const isSchedulable = (effort) => effort.sign > 0 && isExactDuration(effort);

/**
 * Done and remaining effort per PlannedSlot: done effort is `progress / 100 ×`
 * the total effort, consumed in PlannedSlot order. A PlannedSlot whose
 * effort cannot be scheduled takes no done effort.
 * @returns {Map<string, { done: Temporal.Duration, remaining: Temporal.Duration }>}
 */
export function effortSplit(entry) {
    const efforts = entry.planned.map((planned) =>
        isSchedulable(planned.effort)
            ? durationNanoseconds(exactDuration(planned.effort))
            : 0n,
    );
    const total = efforts.reduce((sum, effort) => sum + effort, 0n);
    const progress = Math.min(100, Math.max(0, entry.progress ?? 0));
    let doneLeft =
        (total * BigInt(Math.round(progress * Number(PROGRESS_SCALE)))) /
        FULL_PROGRESS;
    const split = new Map();
    entry.planned.forEach((planned, i) => {
        if (!isSchedulable(planned.effort)) {
            split.set(planned.id, { done: NONE, remaining: planned.effort });
            return;
        }
        const done = efforts[i] < doneLeft ? efforts[i] : doneLeft;
        doneLeft -= done;
        split.set(planned.id, {
            done: nanosecondsToDuration(done),
            remaining: nanosecondsToDuration(efforts[i] - done),
        });
    });
    return split;
}
