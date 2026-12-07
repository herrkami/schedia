import { Temporal } from '../time/temporal_utils.js';
import { allowedEdgesOf, timeBetween } from './derived.js';
import { scheduledInstant } from './limits.js';
import { plannedSpan } from './scheduled.js';

const causeOf = (instant, limit) => ({
    cause: { instant: instant ?? null, limit: limit ?? null },
});

const sameSet = (a, b) =>
    a.length === b.length && a.every((item) => b.includes(item));

/**
 * The `late` and `conflict` problems of a schedule, indexed to tell new ones
 * from these: `late` by its limit.
 */
export function keptProblems(problems) {
    const lateByLimit = new Map();
    for (const problem of problems) {
        if (problem.code !== 'late') continue;
        const same = lateByLimit.get(problem.limit) ?? [];
        same.push(problem);
        lateByLimit.set(problem.limit, same);
    }
    const conflicts = problems.filter(({ code }) => code === 'conflict');
    return { lateByLimit, conflicts };
}

function isKept(problem, kept) {
    if (problem.code === 'late')
        return (kept.lateByLimit.get(problem.limit) ?? []).some(
            (late) =>
                late.edge === problem.edge && sameSet(late.ids, problem.ids),
        );
    return kept.conflicts.some(
        (conflict) =>
            sameSet(conflict.ids, problem.ids) &&
            sameSet(conflict.limits, problem.limits),
    );
}

const isHeldBy = (entry, limit) =>
    entry.planned.some(({ start, end }) =>
        [start, end].some(
            ({ earliest, latest }) =>
                earliest.includes(limit) || latest.includes(limit),
        ),
    );

/** The limit of a new problem that refuses the edit of `entry`. */
function newProblemLimit(problem, entry) {
    if (problem.code === 'late') return problem.limit;
    return (
        problem.limits.find((limit) => entry && isHeldBy(entry, limit)) ??
        problem.limits[0]
    );
}

/** The earliest-resolving end `latest` limit of `entry`, with its instant. */
function earliestEndLatest(state, entry) {
    let first = null;
    for (const planned of entry.planned)
        for (const limit of planned.end.latest) {
            const instant = scheduledInstant(limit, state);
            if (
                instant &&
                (!first || Temporal.Instant.compare(instant, first.instant) < 0)
            )
                first = { instant, limit };
        }
    return first;
}

/**
 * The refusal of a dragged edge (move: start; resize: the given edges) that
 * landed elsewhere than asked, compared in available time (elapsed time for
 * a milestone), so an edge asked in unavailable time lands where asked.
 */
function edgeRefusal(state, edit, entry) {
    const span = entry.planned[0] && plannedSpan(entry, entry.planned[0].id);
    if (!span) return null;
    const asked = { start: edit.from, end: edit.end };
    for (const edge of ['start', 'end']) {
        if (!asked[edge]) continue;
        const shift = timeBetween(state, entry, asked[edge], span[edge]).sign;
        if (shift > 0) {
            const allowed = allowedEdgesOf(state, entry)?.earliestAllowedStart;
            return causeOf(allowed?.instant ?? span[edge], allowed?.limit);
        }
        if (shift < 0) {
            const latest = earliestEndLatest(state, entry);
            return causeOf(latest?.instant ?? span[edge], latest?.limit);
        }
    }
    return null;
}

/** The refusal of a rejected edit: the rejection's instant and limit if any. */
export const rejectionRefusal = ({ rejection }) =>
    causeOf(rejection.instant, rejection.limit);

/**
 * The refusal of a granted edit, previewed in `state` with `problems`: a new
 * `late` or `conflict` (not among `kept`, from `keptProblems`), else the
 * dragged edge landing elsewhere than asked; null for none.
 * @returns {{ cause: { instant: Temporal.Instant | null, limit: object | null } } | null}
 */
export function refusalOf(state, edit, problems, kept) {
    const entry = state.entry(edit.id);
    const added = problems.find(
        (problem) =>
            (problem.code === 'late' || problem.code === 'conflict') &&
            !isKept(problem, kept),
    );
    if (added) {
        const limit = newProblemLimit(added, entry);
        return causeOf(scheduledInstant(limit, state), limit);
    }
    if (edit.type !== 'move' && edit.type !== 'resize') return null;
    return edgeRefusal(state, edit, entry);
}
