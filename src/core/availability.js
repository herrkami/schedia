import { add } from '../time/temporal_utils.js';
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
