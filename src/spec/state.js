import { isValidTimeZone } from '../time/temporal_utils.js';
import { DEFAULT_TIME_ZONE } from '../core/index.js';
import { formatEntry, parseEntry } from './entry.js';

/** @returns {{timeZone: string, entries: object[], problems: object[]}} */
export function parseState(spec) {
    const entries = [];
    const problems = [];
    if (spec === null || typeof spec !== 'object') {
        problems.push({
            code: 'invalid-spec',
            message: 'state: not an object',
            ids: [],
        });
        return { timeZone: DEFAULT_TIME_ZONE, entries, problems };
    }
    let timeZone = spec.timeZone ?? DEFAULT_TIME_ZONE;
    if (!isValidTimeZone(timeZone)) {
        problems.push({
            code: 'invalid-spec',
            message: `timeZone: invalid value ${timeZone}`,
            ids: [],
        });
        timeZone = DEFAULT_TIME_ZONE;
    }
    const seen = new Set();
    if (spec.entries !== undefined && !Array.isArray(spec.entries)) {
        problems.push({
            code: 'invalid-spec',
            message: 'entries: must be a list',
            ids: [],
        });
    }
    for (const entrySpec of Array.isArray(spec.entries) ? spec.entries : []) {
        const parsed = parseEntry(entrySpec, timeZone);
        if (parsed.problem) {
            problems.push(parsed.problem);
        } else if (seen.has(parsed.entry.id)) {
            problems.push({
                code: 'invalid-spec',
                message: `id: duplicate id ${parsed.entry.id}`,
                ids: [parsed.entry.id],
            });
        } else {
            seen.add(parsed.entry.id);
            entries.push(parsed.entry);
        }
    }
    return { timeZone, entries, problems };
}

export function formatState(state) {
    const spec = {};
    if (state.timeZone !== DEFAULT_TIME_ZONE) spec.timeZone = state.timeZone;
    spec.entries = state.entries.map((entry) =>
        formatEntry(entry, state.timeZone),
    );
    return spec;
}
