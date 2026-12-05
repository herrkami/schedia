import { TimeSet } from '../time/time_set.js';
import { formatTime, isValidTimeZone } from '../time/temporal_utils.js';
import { parseTime } from './values.js';

const KINDS = ['weekly', 'intervals', 'union', 'intersection', 'difference'];
const KINDS_WITH_TIME_ZONE = ['weekly', 'intervals'];
const BUILT_IN = new Map([
    ['always', TimeSet.always],
    ['never', TimeSet.never],
]);

const problem = (code, message, ids = []) => ({ code, message, ids });
const isRecord = (value) =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

class InvalidSpec extends Error {}

// `problem` is null when it was already reported.
class Unresolved extends Error {
    constructor(reported) {
        super();
        this.problem = reported;
    }
}

const reject = (message) => {
    throw new InvalidSpec(message);
};

function parseIntervals(list, timeZone) {
    if (!Array.isArray(list)) reject('intervals: must be a list');
    return TimeSet.of(
        list.map((pair) => {
            if (!Array.isArray(pair) || pair.length !== 2) {
                reject('intervals: each item must be [start, end]');
            }
            const [start, end] = pair.map((time) => parseTime(time, timeZone));
            if (!start || !end) {
                reject(`intervals: invalid time in ${JSON.stringify(pair)}`);
            }
            return { start, end };
        }),
    );
}

function parseOperands(kind, list, parseRef) {
    if (!Array.isArray(list)) reject(`${kind}: must be a list of time sets`);
    const count = kind === 'difference' ? 2 : 1;
    if (kind === 'difference' ? list.length !== 2 : list.length < 1) {
        reject(
            `${kind}: needs ${kind === 'difference' ? 'exactly' : 'at least'} ${count} time set${count > 1 ? 's' : ''}`,
        );
    }
    const [first, ...others] = list.map(parseRef);
    return kind === 'difference'
        ? first.difference(others[0])
        : first[kind](...others);
}

/**
 * Parses one TimeSetSpec. `parseRef(ref)` resolves an operand (string or inline spec)
 * and throws `InvalidSpec` or `Unresolved` when it cannot.
 * @returns {TimeSet} @throws {InvalidSpec}
 */
function buildTimeSet(spec, timeZone, parseRef) {
    if (!isRecord(spec)) reject('time set: not an object');
    const kinds = KINDS.filter((kind) => spec[kind] !== undefined);
    const extra = Object.keys(spec).filter(
        (key) => !KINDS.includes(key) && key !== 'timeZone',
    );
    if (kinds.length !== 1 || extra.length > 0) {
        reject(`time set: needs exactly one of ${KINDS.join(', ')}`);
    }
    const [kind] = kinds;
    let zone = timeZone;
    if (spec.timeZone !== undefined) {
        if (!KINDS_WITH_TIME_ZONE.includes(kind)) {
            reject(`timeZone: not allowed with ${kind}`);
        }
        zone = spec.timeZone;
        if (typeof zone !== 'string' || !isValidTimeZone(zone)) {
            reject(`timeZone: invalid value ${zone}`);
        }
    }
    try {
        if (kind === 'weekly') return TimeSet.weekly(spec.weekly, zone);
        if (kind === 'intervals') return parseIntervals(spec.intervals, zone);
        return parseOperands(kind, spec[kind], parseRef);
    } catch (error) {
        if (error instanceof RangeError) reject(error.message);
        throw error;
    }
}

function parseRefWith(ref, timeZone, lookupNamed) {
    if (typeof ref === 'string') {
        return BUILT_IN.get(ref) ?? lookupNamed(ref);
    }
    return buildTimeSet(ref, timeZone, (inner) =>
        parseRefWith(inner, timeZone, lookupNamed),
    );
}

/**
 * Resolves a ref against already parsed named TimeSets; `context` prefixes messages.
 * @returns {{set: TimeSet}|{problem: object}}
 */
export function parseTimeSetRef(ref, timeSets, timeZone, context) {
    const lookupNamed = (id) => {
        const set = timeSets.get(id);
        if (!set) {
            throw new Unresolved(
                problem(
                    'unknown-time-set',
                    `${context}: unknown time set ${id}`,
                    [id],
                ),
            );
        }
        return set;
    };
    try {
        return { set: parseRefWith(ref, timeZone, lookupNamed) };
    } catch (error) {
        if (error instanceof InvalidSpec) {
            return {
                problem: problem(
                    'invalid-spec',
                    `${context}: ${error.message}`,
                ),
            };
        }
        if (error instanceof Unresolved) return { problem: error.problem };
        throw error;
    }
}

/**
 * Resolves the named TimeSets in dependency order. A broken one is dropped
 * with a problem; members of a reference cycle are reported once together.
 * @returns {{timeSets: Map<string, TimeSet>, problems: object[]}}
 */
export function parseTimeSets(spec, timeZone) {
    const timeSets = new Map();
    const problems = [];
    if (spec === undefined) return { timeSets, problems };
    if (!isRecord(spec)) {
        problems.push(problem('invalid-spec', 'timeSets: must be an object'));
        return { timeSets, problems };
    }
    const names = new Set();
    for (const id of Object.keys(spec)) {
        if (BUILT_IN.has(id)) {
            problems.push(
                problem('invalid-spec', `timeSets: ${id} is a reserved name`, [
                    id,
                ]),
            );
        } else names.add(id);
    }
    const failed = new Set();
    const resolving = [];
    const cycleMembers = new Set();

    const lookupFrom = (owner) => (id) => {
        if (!names.has(id)) {
            throw new Unresolved(
                problem(
                    'unknown-time-set',
                    `timeSets.${owner}: unknown time set ${id}`,
                    [owner, id],
                ),
            );
        }
        const at = resolving.indexOf(id);
        if (at >= 0) {
            const members = resolving.slice(at);
            for (const member of members) cycleMembers.add(member);
            problems.push(
                problem(
                    'time-set-cycle',
                    `timeSets: reference cycle ${members.join(' -> ')}`,
                    members,
                ),
            );
            throw new Unresolved(null);
        }
        const set = resolve(id);
        if (set) return set;
        // Cycle members fail silently: the cycle problem covers them.
        throw new Unresolved(
            cycleMembers.has(owner)
                ? null
                : problem(
                      'unknown-time-set',
                      `timeSets.${owner}: uses unusable time set ${id}`,
                      [owner, id],
                  ),
        );
    };

    function resolve(id) {
        if (timeSets.has(id)) return timeSets.get(id);
        if (failed.has(id)) return null;
        resolving.push(id);
        try {
            const lookupNamed = lookupFrom(id);
            const set = buildTimeSet(spec[id], timeZone, (ref) =>
                parseRefWith(ref, timeZone, lookupNamed),
            );
            timeSets.set(id, set);
            return set;
        } catch (error) {
            failed.add(id);
            if (error instanceof InvalidSpec) {
                problems.push(
                    problem(
                        'invalid-spec',
                        `timeSets.${id}: ${error.message}`,
                        [id],
                    ),
                );
            } else if (error instanceof Unresolved) {
                if (error.problem) problems.push(error.problem);
            } else throw error;
            return null;
        } finally {
            resolving.pop();
        }
    }

    for (const id of names) resolve(id);
    return { timeSets, problems };
}

function formatSpec(set, timeZone, formatRef) {
    switch (set.op) {
        case 'intervals':
            return {
                intervals: set.args.map(({ start, end }) => [
                    formatTime(start, timeZone),
                    formatTime(end, timeZone),
                ]),
            };
        case 'weekly': {
            const [{ days, timeZone: weeklyZone }] = set.args;
            const copy = Object.fromEntries(
                Object.entries(days).map(([day, ranges]) => [
                    day,
                    ranges.map((range) => [...range]),
                ]),
            );
            return weeklyZone === timeZone
                ? { weekly: copy }
                : { weekly: copy, timeZone: weeklyZone };
        }
        default:
            return { [set.op]: set.args.map(formatRef) };
    }
}

/**
 * Writes a TimeSet as a ref: a built-in or named id, else an inline spec.
 * @param {Map<string, TimeSet>} timeSets
 */
export function formatTimeSetRef(set, timeSets, timeZone) {
    for (const [id, named] of timeSets) if (named === set) return id;
    if (set === TimeSet.always) return 'always';
    if (set === TimeSet.never) return 'never';
    return formatSpec(set, timeZone, (operand) =>
        formatTimeSetRef(operand, timeSets, timeZone),
    );
}

/** @returns {object} id -> TimeSetSpec */
export function formatTimeSets(timeSets, timeZone) {
    const ref = (operand) => formatTimeSetRef(operand, timeSets, timeZone);
    return Object.fromEntries(
        [...timeSets].map(([id, set]) => [id, formatSpec(set, timeZone, ref)]),
    );
}
