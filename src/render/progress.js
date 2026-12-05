import { addNanoseconds, nanosecondsBetween } from '../time/temporal_utils.js';

const totalNanoseconds = (scheduled) =>
    scheduled.reduce(
        (sum, { start, end }) => sum + nanosecondsBetween(start, end),
        0n,
    );

const PROGRESS_SCALE = 1_000_000n;
const FULL_PROGRESS = 100n * PROGRESS_SCALE;

/** The instant at which `progress` % of the ScheduledSlots' total length is covered; never inside a gap. */
export function progressEnd(scheduled, progress) {
    if (!scheduled.length) return undefined;
    let remaining =
        (totalNanoseconds(scheduled) *
            BigInt(Math.round(progress * Number(PROGRESS_SCALE)))) /
        FULL_PROGRESS;
    for (const { start, end } of scheduled) {
        const length = nanosecondsBetween(start, end);
        if (remaining <= length) return addNanoseconds(start, remaining);
        remaining -= length;
    }
    return scheduled.at(-1).end;
}

/** Progress (0-100) covered at `instant`; an instant in a gap counts up to the end of the ScheduledSlot before it. */
export function progressAt(scheduled, instant) {
    const total = totalNanoseconds(scheduled);
    if (total === 0n) return 0;
    let covered = 0n;
    for (const { start, end } of scheduled) {
        if (instant.epochNanoseconds <= start.epochNanoseconds) break;
        covered += nanosecondsBetween(
            start,
            instant.epochNanoseconds < end.epochNanoseconds ? instant : end,
        );
    }
    return (Number(covered) / Number(total)) * 100;
}
