import {
    add,
    addNanoseconds,
    durationNanoseconds,
    exactDuration,
} from '../time/temporal_utils.js';
import { SEARCH_LIMIT_YEARS } from './propagators.js';

/** Available Intervals for `effort` from `start` on; [] for zero effort. */
export function takeAfter(state, start, effort) {
    if (effort.sign === 0) return [];
    const limit = add(start, SEARCH_LIMIT_YEARS, 'year', state.timeZone);
    return state.availability.take(start, effort, limit);
}

/** Available Intervals for `effort` ending by `end`; [] for zero effort. */
export function takeBefore(state, end, effort) {
    if (effort.sign === 0) return [];
    const limit = add(end, -SEARCH_LIMIT_YEARS, 'year', state.timeZone);
    return state.availability.takeBefore(end, effort, limit);
}

/**
 * `instant` moved by `duration` of available time (elapsed time for a
 * milestone), later for `direction` 1, earlier for -1; unmoved where the
 * available time runs out.
 */
export function shiftInAvailableTime(
    state,
    entry,
    instant,
    duration,
    direction,
) {
    if (entry.kind === 'milestone') {
        const nanoseconds = durationNanoseconds(exactDuration(duration));
        return addNanoseconds(instant, BigInt(direction) * nanoseconds);
    }
    const shifted =
        direction > 0
            ? takeAfter(state, instant, duration)?.at(-1)?.end
            : takeBefore(state, instant, duration)?.[0]?.start;
    return shifted ?? instant;
}
