import { timeBetween } from './derived.js';
import { scheduledInstant } from './limits.js';
import { isScheduledForward, plannedSpan } from './scheduled.js';

const causeOf = (instant, limit) => ({
    cause: { instant: instant ?? null, limit: limit ?? null },
});

const sameSet = (a, b) =>
    a.length === b.length && a.every((item) => b.includes(item));

/**
 * A limit's identity across edits: a dependency by its anchor, since an
 * offset edit replaces the dependency object; any other limit by itself.
 */
const limitKey = (limit) =>
    limit?.ref
        ? `${limit.ref}.${limit.edge} ${limit.side} ${limit.offsetIn ?? ''}`
        : limit;

const REFUSING = new Set(['late', 'conflict', 'dropped-dependency']);
const BY_LIMIT = new Set(['late', 'dropped-dependency']);

/**
 * The problems that refuse a drag step (`late`, `conflict`,
 * `dropped-dependency`) of a schedule, indexed to tell new ones from these:
 * `late` and `dropped-dependency` by their code and limit's key.
 */
export function keptProblems(problems) {
    const byLimit = new Map();
    for (const problem of problems) {
        if (!BY_LIMIT.has(problem.code)) continue;
        const key = `${problem.code} ${limitKey(problem.limit)}`;
        const same = byLimit.get(key) ?? [];
        same.push(problem);
        byLimit.set(key, same);
    }
    const conflicts = problems.filter(({ code }) => code === 'conflict');
    return { byLimit, conflicts };
}

function isKept(problem, kept) {
    if (BY_LIMIT.has(problem.code))
        return (
            kept.byLimit.get(`${problem.code} ${limitKey(problem.limit)}`) ?? []
        ).some(
            (late) =>
                late.edge === problem.edge && sameSet(late.ids, problem.ids),
        );
    return kept.conflicts.some(
        (conflict) =>
            sameSet(conflict.ids, problem.ids) &&
            sameSet(
                conflict.limits.map(limitKey),
                problem.limits.map(limitKey),
            ),
    );
}

const isLimitOf = (entry, limit) =>
    entry.planned.some(({ start, end }) =>
        [start, end].some(
            ({ earliest, latest }) =>
                earliest.includes(limit) || latest.includes(limit),
        ),
    );

/** The limit of a new problem that refuses the edit of `entry`. */
function newProblemLimit(problem, entry) {
    if (BY_LIMIT.has(problem.code)) return problem.limit;
    return (
        problem.limits.find((limit) => entry && isLimitOf(entry, limit)) ??
        problem.limits[0]
    );
}

/**
 * The limit behind a window side's cause, following causes carried from
 * other entries' edges (`{ id, edge }`) to the limit that set them; null
 * without one.
 */
function windowCauseLimit(state, entry, edge, side) {
    const seen = new Set();
    let cause = entry.window?.[edge][`${side}Cause`];
    while (cause && !cause.limit) {
        const key = `${cause.id}.${cause.edge}`;
        if (seen.has(key)) return null;
        seen.add(key);
        cause = state.entry(cause.id)?.window?.[cause.edge][`${side}Cause`];
    }
    return cause?.limit ?? null;
}

/**
 * The refusal of a dragged edge (move: start; resize: the given edges) that
 * landed elsewhere than asked, compared in available time (elapsed time for
 * a milestone), so an edge asked in unavailable time lands where asked. The
 * cause is the limit that set where it landed: the window's earliest cause
 * of that edge when it landed later, the window's latest end cause when it
 * landed earlier (a `+` placement gives way to the latest end).
 */
function edgeRefusal(state, edit, entry) {
    const span = entry.planned[0] && plannedSpan(entry, entry.planned[0].id);
    if (!span) return null;
    const asked = { start: edit.from, end: edit.end };
    for (const edge of ['start', 'end']) {
        if (!asked[edge]) continue;
        const shift = timeBetween(state, entry, asked[edge], span[edge]).sign;
        if (shift === 0) continue;
        const limit =
            shift > 0
                ? windowCauseLimit(state, entry, edge, 'earliest')
                : windowCauseLimit(state, entry, 'end', 'latest');
        const instant = limit && scheduledInstant(limit, state);
        return causeOf(instant ?? span[edge], limit);
    }
    return null;
}

/**
 * The edges a `time` edit asks for, as a resize names them. A written end
 * lands only on an entry scheduled from its end, or a task whose effort
 * fits; a milestone's start and end are one instant, asked as `from`.
 */
function askedByTime({ edge, instant }, entry, effortFit) {
    const forward = isScheduledForward(entry);
    if (entry.kind === 'milestone') {
        if (edge !== 'end') return { from: instant };
        return forward ? {} : { end: instant };
    }
    const endLands = effortFit === 'fit' || !forward;
    return {
        from: edge === 'end' ? undefined : instant,
        end: edge === 'end' && endLands ? instant : undefined,
    };
}

/** The refusal of a rejected edit: the rejection's instant and limit if any. */
export const rejectionRefusal = ({ rejection }) =>
    causeOf(rejection.instant, rejection.limit);

/** Edits that write a limit: whatever problems the limit brings show instead of refusing it. */
const WRITES_LIMIT = new Set(['time', 'offset']);

/**
 * The refusal of a granted edit, previewed in `state` with `problems`: for
 * an edit not writing a limit, a new `late`, `conflict` or
 * `dropped-dependency` (not among `kept`, from `keptProblems`); else the
 * dragged edge landing elsewhere than asked; null for none. A `time` edit
 * asks for the edges it writes, but not for the end of a task scheduled
 * forward under `effortFit` `'flag'`, whose bar stays.
 * @returns {{ cause: { instant: Temporal.Instant | null, limit: object | null } } | null}
 */
export function refusalOf(state, edit, problems, kept, effortFit = 'flag') {
    const entry = state.entry(edit.id);
    const added =
        !WRITES_LIMIT.has(edit.type) &&
        problems.find(
            (problem) => REFUSING.has(problem.code) && !isKept(problem, kept),
        );
    if (added) {
        const limit = newProblemLimit(added, entry);
        return causeOf(scheduledInstant(limit, state), limit);
    }
    if (edit.type === 'time')
        return edgeRefusal(state, askedByTime(edit, entry, effortFit), entry);
    if (edit.type !== 'move' && edit.type !== 'resize') return null;
    return edgeRefusal(state, edit, entry);
}
