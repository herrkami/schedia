import { formatEntry, parseEntry } from './entry.js';

const DEFAULT_TIME_ZONE = 'UTC';

/** @returns {{timeZone: string, entries: object[], problems: object[]}} */
export function parseState(spec) {
    const timeZone = spec.timeZone ?? DEFAULT_TIME_ZONE;
    const entries = [];
    const problems = [];
    const seen = new Set();
    for (const entrySpec of spec.entries ?? []) {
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
