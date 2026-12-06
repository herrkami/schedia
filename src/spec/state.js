import { isValidTimeZone } from '../time/temporal_utils.js';
import { TimeSet } from '../time/time_set.js';
import { DEFAULT_TIME_ZONE } from '../core/index.js';
import { formatEntry, parseEntry, unknownTimeSetProblem } from './entry.js';
import {
    formatTimeSetRef,
    formatTimeSets,
    parseTimeSetRef,
    parseTimeSets,
} from './time_set.js';

/** @returns {{timeZone: string, timeSets: Map, availability: TimeSet, entries: object[], problems: object[]}} */
export function parseState(spec) {
    const entries = [];
    const problems = [];
    if (spec === null || typeof spec !== 'object') {
        problems.push({
            code: 'invalid-spec',
            message: 'state: not an object',
            ids: [],
        });
        return {
            timeZone: DEFAULT_TIME_ZONE,
            timeSets: new Map(),
            availability: TimeSet.always,
            entries,
            problems,
        };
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
    const parsedSets = parseTimeSets(spec.timeSets, timeZone);
    const { timeSets } = parsedSets;
    problems.push(...parsedSets.problems);
    let availability = TimeSet.always;
    if (spec.availability !== undefined) {
        const parsed = parseTimeSetRef(
            spec.availability,
            timeSets,
            timeZone,
            'availability',
        );
        if (parsed.set) availability = parsed.set;
        else problems.push(parsed.problem);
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
        const problem =
            parsed.problem ?? unknownTimeSetProblem(parsed.entry, timeSets);
        if (problem) {
            problems.push(problem);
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
    return { timeZone, timeSets, availability, entries, problems };
}

export function formatState(state) {
    const spec = {};
    if (state.timeZone !== DEFAULT_TIME_ZONE) spec.timeZone = state.timeZone;
    if (state.timeSets.size > 0) {
        spec.timeSets = formatTimeSets(state.timeSets, state.timeZone);
    }
    if (state.availability !== TimeSet.always) {
        spec.availability = formatTimeSetRef(
            state.availability,
            state.timeSets,
            state.timeZone,
        );
    }
    spec.entries = state.entries.map((entry) =>
        formatEntry(entry, state.timeZone),
    );
    return spec;
}
