import {
    Temporal,
    addDuration,
    addNanoseconds,
    durationNanoseconds,
    exactDuration,
    isExactDuration,
    nanosecondsBetween,
    nanosecondsToDuration,
} from '../time/temporal_utils.js';
import { TimeSet } from '../time/time_set.js';
import { shiftInAvailableTime } from './availability.js';
import { allowedEdgesOf, timeBetween } from './derived.js';
import {
    dependenciesOf,
    describeLimit,
    dependencyTypeFor,
    findDependency,
    isFixed,
    resolveDependency,
    shiftByOffset,
} from './limits.js';
import { snap } from './snap.js';
import {
    isScheduledForward,
    plannedSpan,
    scheduledEnd,
    scheduledStart,
} from './scheduled.js';
import { State } from './state.js';

const reject = (code, message, ids, details) => ({
    granted: false,
    rejection: { code, message, ids, ...details },
});

const grant = (...ids) => ({ granted: true, changed: new Set(ids) });

const exactNanoseconds = (duration) =>
    durationNanoseconds(exactDuration(duration));
const isId = (value) => typeof value === 'string' && value !== '';
const isEdge = (value) =>
    Array.isArray(value?.earliest) && Array.isArray(value.latest);
const isPlannedSlot = (value) =>
    isEdge(value?.start) &&
    isEdge(value.end) &&
    value.effort instanceof Temporal.Duration;
const isEntry = (value) =>
    isId(value?.id) &&
    Array.isArray(value.planned) &&
    value.planned.every(isPlannedSlot);

const isEdgeRef = (value) =>
    isId(value?.id) && ['start', 'end'].includes(value.edge);

/** @returns {string|null} why a dependency key is malformed */
function keyMalformation({ type, edge, list, ref, side }) {
    if (!['start', 'end'].includes(edge))
        return `${type} edge must be start or end`;
    if (!['earliest', 'latest'].includes(list))
        return `${type} list must be earliest or latest`;
    if (!isEdgeRef(ref)) return `${type} ref must be { id, edge }`;
    if (!['after', 'before'].includes(side))
        return `${type} side must be after or before`;
    return null;
}

/** @returns {string|null} why the edit is malformed, null if well-formed */
function malformation(edit) {
    if (edit === null || typeof edit !== 'object') return 'not an object';
    if (edit.type === 'add') {
        return isEntry(edit.entry) ? null : 'add needs an entry';
    }
    if (!isId(edit.id)) return `${edit.type} needs an id`;
    switch (edit.type) {
        case 'remove':
            return null;
        case 'update':
            return isEntry(edit.entry) ? null : 'update needs an entry';
        case 'progress':
            return Number.isFinite(edit.progress)
                ? null
                : 'progress must be a finite number';
        case 'move':
            return isFixed(edit.from) ? null : 'move needs from as an Instant';
        case 'resize':
            if (edit.effort !== undefined)
                return 'resize sets from or end, not effort';
            if (edit.from === undefined && edit.end === undefined)
                return 'resize needs from or end';
            if (edit.from !== undefined && !isFixed(edit.from))
                return 'resize from must be an Instant';
            if (edit.end !== undefined && !isFixed(edit.end))
                return 'resize end must be an Instant';
            return null;
        case 'offset':
            return (
                keyMalformation(edit) ??
                (edit.offset instanceof Temporal.Duration
                    ? null
                    : 'offset must be a Duration')
            );
        case 'depend':
            if (!['start', 'end'].includes(edit.edge))
                return 'depend edge must be start or end';
            return isEdgeRef(edit.ref)
                ? null
                : 'depend ref must be { id, edge }';
        case 'undepend':
            return keyMalformation(edit);
        case 'rewire':
            return (
                keyMalformation(edit) ??
                (isEdgeRef(edit.to?.head) && isEdgeRef(edit.to.tail)
                    ? null
                    : 'rewire to must be { head, tail } of { id, edge }')
            );
        case 'time':
            if (!['start', 'end', 'both'].includes(edit.edge))
                return 'time edge must be start, end or both';
            return isFixed(edit.instant)
                ? null
                : 'time needs instant as an Instant';
        default:
            return `unknown edit type ${edit.type}`;
    }
}

const hasLimits = (entry) =>
    entry.planned.some(({ start, end }) =>
        [start, end].some(
            ({ earliest, latest }) => earliest.length + latest.length > 0,
        ),
    );

const withoutDependenciesTo = (edge, id) => {
    const kept = (limits) =>
        limits.filter((limit) => isFixed(limit) || limit.ref !== id);
    return { earliest: kept(edge.earliest), latest: kept(edge.latest) };
};

const sumOfEfforts = (entry) =>
    nanosecondsToDuration(
        entry.planned.reduce(
            (sum, { effort }) => sum + exactNanoseconds(effort),
            0n,
        ),
    );

/**
 * `entry` with `instant` as the time limit of its first start (`'start'`,
 * in `earliest`) or last end (`'end'`, in `latest`): it replaces `replaced`,
 * the time that sets that edge, in both lists of that edge (an `at` lock
 * holds it in both), or else is appended.
 */
function withTimeWritten(entry, edge, instant, replaced) {
    const index = edge === 'start' ? 0 : entry.planned.length - 1;
    const list = edge === 'start' ? 'earliest' : 'latest';
    const planned = entry.planned[index];
    const replace = (limits) =>
        limits.map((limit) =>
            isFixed(limit) && limit.equals(replaced) ? instant : limit,
        );
    const written = {
        ...planned,
        [edge]: replaced
            ? {
                  earliest: replace(planned[edge].earliest),
                  latest: replace(planned[edge].latest),
              }
            : { ...planned[edge], [list]: [...planned[edge][list], instant] },
    };
    return {
        ...entry,
        planned: entry.planned.map((each, i) => (i === index ? written : each)),
    };
}

const withFirstPlanned = (entry, planned) => ({
    ...entry,
    planned: [planned, ...entry.planned.slice(1)],
});

/** @returns {bigint} nanoseconds of `timeSet`, negative when `to` is earlier */
const measureBetween = (timeSet, from, to) =>
    Temporal.Instant.compare(from, to) <= 0
        ? exactNanoseconds(timeSet.measure(from, to))
        : -exactNanoseconds(timeSet.measure(to, from));

const withLimitReplaced = (entry, limit, replacement) => {
    const replaced = (limits) =>
        limits.map((each) => (each === limit ? replacement : each));
    const edge = ({ earliest, latest }) => ({
        earliest: replaced(earliest),
        latest: replaced(latest),
    });
    return {
        ...entry,
        planned: entry.planned.map((planned) => ({
            ...planned,
            start: edge(planned.start),
            end: edge(planned.end),
        })),
    };
};

const withLimitRemoved = (entry, limit) => {
    const kept = (limits) => limits.filter((each) => each !== limit);
    const edge = ({ earliest, latest }) => ({
        earliest: kept(earliest),
        latest: kept(latest),
    });
    return {
        ...entry,
        planned: entry.planned.map((planned) => ({
            ...planned,
            start: edge(planned.start),
            end: edge(planned.end),
        })),
    };
};

/** Appends `limit` to the `list` of the first start or last end (`edge`). */
const withLimitAdded = (entry, edge, list, limit) => {
    const index = edge === 'start' ? 0 : entry.planned.length - 1;
    return {
        ...entry,
        planned: entry.planned.map((planned, i) =>
            i === index
                ? {
                      ...planned,
                      [edge]: {
                          ...planned[edge],
                          [list]: [...planned[edge][list], limit],
                      },
                  }
                : planned,
        ),
    };
};

/** The scheduled instant of the first start or last end (`edge`). */
const edgeInstant = (entry, edge) =>
    edge === 'start' ? scheduledStart(entry) : scheduledEnd(entry);

/** The only writer of `planned` and `progress`; grants or rejects edits. */
export class Planner {
    snapDuration = Temporal.Duration.from('P1D');
    /** What a `time` edit does to a task's effort: `'flag'` keeps it, `'fit'` fits it to the new span. */
    effortFit = 'flag';

    constructor(state) {
        this.state = state;
    }

    /** Ignores a snap that is not positive: drag stepping would not advance. */
    setSnap(duration) {
        if (duration.sign <= 0) return;
        this.snapDuration = duration;
    }

    /** Any mode but `'fit'` is `'flag'`. */
    setEffortFit(mode) {
        this.effortFit = mode === 'fit' ? 'fit' : 'flag';
    }

    snap(instant) {
        return snap(instant, this.snapDuration, this.state.timeZone);
    }

    /** Applies the edit without scheduling. */
    apply(edit) {
        const { state } = this;
        const invalid = this.#invalid(edit);
        if (invalid) return invalid;
        const known = state.entry(edit.id);
        switch (edit.type) {
            case 'add':
                return this.#write(edit.entry, null);
            case 'update':
                return this.#write({ ...edit.entry, id: edit.id }, known);
            case 'remove':
                return this.#remove(known);
            case 'progress': {
                const progress = Math.min(100, Math.max(0, edit.progress));
                state.replace({ ...known, progress });
                return grant(edit.id);
            }
            case 'move':
                return this.#move(known, this.snap(edit.from));
            case 'resize':
                return this.#resize(known, edit);
            case 'offset':
                return this.#setOffset(known, edit);
            case 'depend':
                return this.#depend(known, edit.edge, edit.ref);
            case 'undepend':
                return this.#undepend(known, edit);
            case 'rewire':
                return this.#rewire(known, edit);
            case 'time':
                return this.#time(known, edit.edge, this.snap(edit.instant));
        }
    }

    /**
     * The edit with its instants snapped and a resize kept at least one snap
     * step long. Rejections that clamping cannot avoid come from `apply`.
     * @returns {{ edit: object } | { granted: false, rejection: object }}
     */
    clamp(edit) {
        const invalid = this.#invalid(edit);
        if (invalid) return invalid;
        if (edit.type === 'time') {
            return { edit: { ...edit, instant: this.snap(edit.instant) } };
        }
        if (edit.type !== 'move' && edit.type !== 'resize') {
            return { edit };
        }
        const entry = this.state.entry(edit.id);
        const span =
            entry.planned[0] && plannedSpan(entry, entry.planned[0].id);
        const clamped = { ...edit };
        if (edit.from) clamped.from = this.snap(edit.from);
        if (edit.end) clamped.end = this.snap(edit.end);
        if (edit.type === 'resize' && !edit.end && span) {
            const latestStart = this.step(span.end, -1);
            if (Temporal.Instant.compare(clamped.from, latestStart) > 0)
                clamped.from = latestStart;
        }
        const start = clamped.from ?? span?.start;
        if (clamped.end && start) {
            const earliestEnd = this.step(start, 1);
            if (Temporal.Instant.compare(clamped.end, earliestEnd) < 0)
                clamped.end = earliestEnd;
        }
        return { edit: clamped };
    }

    /**
     * One snap step later (direction 1) or earlier (-1); for a `dependencyKey`
     * (an `offset` edit without its offset) whose dependency has an offset in a TimeSet, one
     * snap step of that TimeSet's time, snapped.
     */
    step(instant, direction, dependencyKey) {
        const offsetIn =
            dependencyKey && this.#dependencyOf(dependencyKey)?.limit.offsetIn;
        const shifted =
            offsetIn &&
            shiftByOffset(
                instant,
                { offset: this.snapDuration, offsetIn },
                this.state,
                direction,
            );
        if (shifted) return this.snap(shifted);
        const duration =
            direction < 0 ? this.snapDuration.negated() : this.snapDuration;
        return this.snap(addDuration(instant, duration, this.state.timeZone));
    }

    /**
     * The offset of the dependency of `dependencyKey` (an `offset` edit without its offset) for
     * an offset drag whose pointer, read as the limited edge, is at `instant`, in
     * the offset's TimeSet or calendar time. When the offset moves the edge, the
     * edge follows the pointer and the offset bar's outer end stays; otherwise
     * the edge stays and the outer end follows the pointer, so the offset bar
     * always grows the way the pointer goes. Negative past the edge;
     * undefined when the dependency or the edge does not resolve.
     */
    offsetAt(dependencyKey, instant) {
        const { state } = this;
        const { entry, limit } = this.#dependencyOf(dependencyKey) ?? {};
        const edge =
            limit &&
            (dependencyKey.edge === 'start'
                ? scheduledStart(entry)
                : scheduledEnd(entry));
        const direction = limit?.side === 'after' ? -1 : 1;
        const outer = edge && shiftByOffset(edge, limit, state, direction);
        if (!outer) return undefined;
        const setsEdge = this.#movesEdge(entry, dependencyKey.edge, limit);
        const [inner, far] = setsEdge
            ? [instant, outer]
            : [edge, addNanoseconds(outer, nanosecondsBetween(edge, instant))];
        const timeSet = limit.offsetIn
            ? state.timeSets.get(limit.offsetIn)
            : TimeSet.always;
        return nanosecondsToDuration(
            direction < 0
                ? measureBetween(timeSet, far, inner)
                : measureBetween(timeSet, inner, far),
        );
    }

    /**
     * Whether an offset change of dependency `limit` moves the entry's `edge`: the
     * dependency sets that edge, or the edge the placement counts from.
     */
    #movesEdge(entry, edge, limit) {
        const anchorAt = resolveDependency(limit, this.state);
        if (!anchorAt) return false;
        const scheduled =
            edge === 'start' ? scheduledStart(entry) : scheduledEnd(entry);
        if (anchorAt.equals(scheduled)) return true;
        const forward = isScheduledForward(entry);
        if (forward !== (edge === 'start')) return false;
        const allowed = allowedEdgesOf(this.state, entry);
        const countedFrom = forward
            ? allowed?.earliestAllowedStart
            : allowed?.latestAllowedEnd;
        return Boolean(countedFrom?.instant.equals(anchorAt));
    }

    /** The entry of `dependencyKey` and the dependency it names, undefined for none. */
    #dependencyOf(dependencyKey) {
        const entry = this.state.entry(dependencyKey.id);
        const limit = entry && findDependency(entry, dependencyKey);
        return limit && { entry, limit };
    }

    /**
     * The placement that puts the entry at `start` / `lastEnd`, its duration
     * negative before the earliest allowed start or after the latest allowed
     * end, with `countedFrom`, that allowed edge and the limit that sets it;
     * undefined without the side the entry is scheduled from.
     * @returns {{ sign: 1 | -1, duration: Temporal.Duration, countedFrom: { instant: Temporal.Instant, limit: object | null } } | undefined}
     */
    #placementAt(entry, start, lastEnd) {
        const allowed = allowedEdgesOf(this.state, entry);
        if (isScheduledForward(entry)) {
            const from = allowed?.earliestAllowedStart;
            if (!from) return undefined;
            const duration = timeBetween(
                this.state,
                entry,
                from.instant,
                start,
            );
            return { sign: 1, duration, countedFrom: from };
        }
        const to = allowed?.latestAllowedEnd;
        if (!to) return undefined;
        const duration = timeBetween(this.state, entry, lastEnd, to.instant);
        return { sign: -1, duration, countedFrom: to };
    }

    /**
     * Writes the placement (from `#placementAt`) into `edited`, null for
     * zero; rejects one below zero. Without one, an entry without limits
     * takes a fixed earliest start at `start`; one with limits has a limit
     * that does not resolve.
     */
    #writePlacement(edited, countedPlacement, start) {
        const { id } = edited;
        if (!countedPlacement) {
            if (hasLimits(edited)) {
                return reject(
                    'invalid-edit',
                    `invalid edit: ${id} has an unresolved limit`,
                    [id],
                );
            }
            const [first] = edited.planned;
            return this.#replace(
                withFirstPlanned(edited, {
                    ...first,
                    start: { ...first.start, earliest: [start] },
                }),
                null,
            );
        }
        const { countedFrom, ...placement } = countedPlacement;
        if (placement.duration.sign < 0)
            return this.#outsideSlack(id, countedFrom);
        return this.#replace(
            edited,
            placement.duration.sign > 0 ? placement : null,
        );
    }

    #replace(entry, placement) {
        this.state.replace({ ...entry, placement });
        return grant(entry.id);
    }

    /**
     * `instant` is where the slack ends, `limit` null when no limit of the
     * entry's own sets it.
     */
    #outsideSlack(id, { instant, limit }) {
        const by = limit && ` (${describeLimit(limit, this.state.timeZone)})`;
        const ref = limit && !isFixed(limit) ? limit.ref : undefined;
        return reject(
            'outside-slack',
            `${id} cannot move past where its slack ends${by ?? ''}`,
            ref && ref !== id ? [id, ref] : [id],
            { instant, limit },
        );
    }

    /** @returns {object|null} the rejection of an edit malformed or about an unknown entry */
    #invalid(edit) {
        const { state } = this;
        const malformed = malformation(edit);
        if (malformed) {
            const ids = isId(edit?.id) ? [edit.id] : [];
            return reject('invalid-edit', `invalid edit: ${malformed}`, ids);
        }
        if (edit.type === 'add') {
            if (state.entry(edit.entry.id)) {
                return reject(
                    'duplicate-entry',
                    `entry ${edit.entry.id} already exists`,
                    [edit.entry.id],
                );
            }
        } else if (!state.entry(edit.id)) {
            return reject('unknown-entry', `unknown entry ${edit.id}`, [
                edit.id,
            ]);
        }
        return null;
    }

    // `previous` is the entry being replaced, null for an addition.
    #write(entry, previous) {
        const { state } = this;
        for (const { ref } of dependenciesOf(entry)) {
            if (ref !== entry.id && !state.entry(ref)) {
                return reject(
                    'unknown-ref',
                    `${entry.id} is anchored to unknown entry ${ref}`,
                    [entry.id, ref],
                );
            }
        }
        const tentative = new State({ timeZone: state.timeZone });
        tentative.replaceAll(
            previous
                ? state.entries.map((e) => (e === previous ? entry : e))
                : [...state.entries, entry],
        );
        const existing = new Set(state.order().members.map((e) => e.id));
        const created = tentative
            .order()
            .members.map((e) => e.id)
            .filter((id) => !existing.has(id));
        if (created.length > 0) {
            return reject(
                'cycle',
                `dependencies would form a cycle among ${created.join(', ')}`,
                created,
            );
        }
        if (entry.planned.some((planned) => !isExactDuration(planned.effort))) {
            return reject(
                'invalid-edit',
                `invalid edit: ${entry.id} has an effort with years or months`,
                [entry.id],
            );
        }
        if (entry.kind === 'task') {
            if (
                entry.planned.length === 0 ||
                entry.planned.some((planned) => planned.effort.sign <= 0)
            ) {
                return this.#nonPositive(entry.id);
            }
        } else if (
            entry.planned.length !== 1 ||
            entry.planned[0].effort.sign !== 0
        ) {
            return reject(
                'invalid-edit',
                `invalid edit: a ${entry.kind} needs exactly one PlannedSlot with zero effort`,
                [entry.id],
            );
        }
        if (previous) state.replace(entry);
        else state.add(entry);
        return grant(entry.id);
    }

    /** @returns {bigint} available nanoseconds, negative when `to` is earlier */
    #availableBetween(from, to) {
        return measureBetween(this.state.availability, from, to);
    }

    #nonPositive(id) {
        return reject('non-positive-effort', `${id} needs a positive effort`, [
            id,
        ]);
    }

    #remove(entry) {
        const { state } = this;
        const changed = new Set([entry.id]);
        const entries = [];
        for (const other of state.entries) {
            if (other === entry) continue;
            if (!state.dependents(entry.id).includes(other)) {
                entries.push(other);
                continue;
            }
            changed.add(other.id);
            entries.push({
                ...other,
                planned: other.planned.map((planned) => ({
                    ...planned,
                    start: withoutDependenciesTo(planned.start, entry.id),
                    end: withoutDependenciesTo(planned.end, entry.id),
                })),
            });
        }
        state.replaceAll(entries);
        return { granted: true, changed };
    }

    // `start` is snapped. A group follows its children. The move writes the
    // placement or the offset, keeping the available time from start to end.
    #move(entry, start) {
        const { id } = entry;
        if (entry.kind === 'group') {
            return reject('invalid-edit', `invalid edit: ${id} is a group`, [
                id,
            ]);
        }
        const spanStart = scheduledStart(entry);
        if (!spanStart) return this.#writePlacement(entry, undefined, start);
        const spanTime = timeBetween(
            this.state,
            entry,
            spanStart,
            scheduledEnd(entry),
        );
        const end = shiftInAvailableTime(this.state, entry, start, spanTime, 1);
        // Unmoved where the available time runs out.
        if (spanTime.sign > 0 && end.equals(start)) {
            return reject(
                'no-available-time',
                `${id} finds no available time after its new start`,
                [id],
            );
        }
        return this.#writePlacement(
            entry,
            this.#placementAt(entry, start, end),
            start,
        );
    }

    /**
     * Writes `offset` into the dependency the key names, keeping its time set
     * and the placement. A negative offset flips the side and is written as
     * its absolute value.
     */
    #setOffset(entry, { id, edge, list, ref, side, offset }) {
        const limit = findDependency(entry, { edge, list, ref, side });
        if (!limit) {
            return reject(
                'unknown-dependency',
                `${id} has no dependency ${side} ${ref.id}.${ref.edge} in ${edge}.${list}`,
                [id],
            );
        }
        if (!isExactDuration(offset)) {
            return reject(
                'non-exact-offset',
                `${id} cannot have an offset in months or years`,
                [id],
            );
        }
        if (offset.sign >= 0) {
            return this.#replace(
                withLimitReplaced(entry, limit, { ...limit, offset }),
                entry.placement ?? null,
            );
        }
        const flipped = side === 'after' ? 'before' : 'after';
        if (findDependency(entry, { edge, list, ref, side: flipped })) {
            return reject(
                'invalid-edit',
                `invalid edit: ${id} already has a dependency ${flipped} ${ref.id}.${ref.edge} in ${edge}.${list}`,
                [id],
            );
        }
        return this.#replace(
            withLimitReplaced(entry, limit, {
                ...limit,
                side: flipped,
                offset: offset.negated(),
            }),
            entry.placement ?? null,
        );
    }

    /**
     * Adds a dependency of the first start or last end (`edge`) of `entry` on
     * `ref`, typed by `dependencyTypeFor`, with `offset` in `offsetIn`
     * (calendar time for null).
     */
    #depend(
        entry,
        edge,
        ref,
        offset = new Temporal.Duration(),
        offsetIn = null,
    ) {
        const { id } = entry;
        if (ref.id === id) {
            return reject(
                'invalid-edit',
                `invalid edit: ${id} cannot depend on itself`,
                [id],
            );
        }
        const tail = this.state.entry(ref.id);
        if (!tail) {
            return reject(
                'unknown-ref',
                `${id} is anchored to unknown entry ${ref.id}`,
                [id, ref.id],
            );
        }
        const { list, side } = dependencyTypeFor(
            { edge: ref.edge, instant: edgeInstant(tail, ref.edge) },
            { edge, instant: edgeInstant(entry, edge) },
        );
        if (findDependency(entry, { edge, list, ref, side })) {
            return reject(
                'invalid-edit',
                `invalid edit: ${id} already has a dependency ${side} ${ref.id}.${ref.edge} in ${edge}.${list}`,
                [id],
            );
        }
        const limit = { ref: ref.id, edge: ref.edge, side, offset, offsetIn };
        return this.#write(withLimitAdded(entry, edge, list, limit), entry);
    }

    /** The dependency `key` names, or the rejection for none. */
    #keyed(entry, { edge, list, ref, side }) {
        const limit = findDependency(entry, { edge, list, ref, side });
        if (limit) return { limit };
        return reject(
            'unknown-dependency',
            `${entry.id} has no dependency ${side} ${ref.id}.${ref.edge} in ${edge}.${list}`,
            [entry.id],
        );
    }

    #undepend(entry, key) {
        const { limit, rejection } = this.#keyed(entry, key);
        if (!limit) return { granted: false, rejection };
        return this.#replace(
            withLimitRemoved(entry, limit),
            entry.placement ?? null,
        );
    }

    /**
     * Moves the dependency `key` names to `to.head`, anchored at `to.tail`,
     * typed again and keeping its offset; refused as a whole.
     */
    #rewire(entry, { to, ...key }) {
        const { limit, rejection } = this.#keyed(entry, key);
        if (!limit) return { granted: false, rejection };
        const head = this.state.entry(to.head.id);
        if (!head) {
            return reject('unknown-entry', `unknown entry ${to.head.id}`, [
                to.head.id,
            ]);
        }
        const removed = withLimitRemoved(entry, limit);
        this.state.replace(removed);
        const result = this.#depend(
            head === entry ? removed : head,
            to.head.edge,
            to.tail,
            limit.offset,
            limit.offsetIn,
        );
        if (!result.granted) {
            this.state.replace(entry);
            return result;
        }
        return grant(entry.id, head.id);
    }

    /**
     * Writes `instant` (snapped) as the time limit of the first start, the
     * last end or, for `'both'`, the start with the end an effort of
     * available time later. A milestone writes its one time on the edge it
     * is scheduled from. Under `effortFit` `'fit'`, a task's first effort
     * changes by the available time the edge travels from its scheduled
     * position. A placement counted from a written edge is cleared.
     */
    #time(entry, edge, instant) {
        const { id } = entry;
        if (entry.kind === 'group') {
            return reject('invalid-edit', `invalid edit: ${id} is a group`, [
                id,
            ]);
        }
        const forward = isScheduledForward(entry);
        if (entry.kind === 'milestone') edge = forward ? 'start' : 'end';
        // The own time in the written list that counts: the latest in
        // `earliest`, the earliest in `latest`; the others never set the edge.
        const ownTime = (side) => {
            const times =
                side === 'start'
                    ? entry.planned[0].start.earliest.filter(isFixed)
                    : entry.planned.at(-1).end.latest.filter(isFixed);
            const sign = side === 'start' ? 1 : -1;
            return times.reduce(
                (best, time) =>
                    !best || sign * Temporal.Instant.compare(time, best) > 0
                        ? time
                        : best,
                undefined,
            );
        };
        let written = entry;
        if (edge !== 'end')
            written = withTimeWritten(
                written,
                'start',
                instant,
                ownTime('start'),
            );
        if (edge !== 'start') {
            const end =
                edge === 'both'
                    ? shiftInAvailableTime(
                          this.state,
                          entry,
                          instant,
                          sumOfEfforts(entry),
                          1,
                      )
                    : instant;
            written = withTimeWritten(written, 'end', end, ownTime('end'));
        }
        if (
            this.effortFit === 'fit' &&
            entry.kind === 'task' &&
            edge !== 'both'
        ) {
            const scheduled =
                edge === 'start' ? scheduledStart(entry) : scheduledEnd(entry);
            if (scheduled) {
                const travelled =
                    edge === 'start'
                        ? this.#availableBetween(instant, scheduled)
                        : this.#availableBetween(scheduled, instant);
                const effort = nanosecondsToDuration(
                    exactNanoseconds(entry.planned[0].effort) + travelled,
                );
                if (effort.sign <= 0) return this.#nonPositive(id);
                written = withFirstPlanned(written, {
                    ...written.planned[0],
                    effort,
                });
            }
        }
        const countedFrom = entry.placement?.sign === 1 ? 'start' : 'end';
        const placementCleared =
            edge === 'both' || (entry.placement && edge === countedFrom);
        return this.#replace(
            written,
            placementCleared ? null : (entry.placement ?? null),
        );
    }

    // Changes planned[0]'s effort by the available time each dragged edge
    // travels, not by the span: a started task's span may hold a gap before
    // now. Without a span, the effort is the available time between the
    // edges. The given instants are snapped. The new placement puts the
    // edge the entry is scheduled from (its first start when forward, else
    // its last end) where the resize leaves it.
    #resize(entry, { id, from, end }) {
        if (entry.kind !== 'task') {
            return reject(
                'invalid-edit',
                `invalid edit: ${id} is a ${entry.kind}`,
                [id],
            );
        }
        const [firstPlanned] = entry.planned;
        const span = plannedSpan(entry, firstPlanned.id);
        if ((from === undefined || end === undefined) && !span) {
            const kept = from === undefined ? 'start' : 'end';
            return reject(
                'invalid-edit',
                `invalid edit: ${id} has no scheduled ${kept} to keep`,
                [id],
            );
        }
        // Defaults come from the schedule and stay as they are.
        const newStart = from ? this.snap(from) : span.start;
        const newEnd = end ? this.snap(end) : span.end;
        const effort = span
            ? nanosecondsToDuration(
                  exactNanoseconds(firstPlanned.effort) +
                      this.#availableBetween(newStart, span.start) +
                      this.#availableBetween(span.end, newEnd),
              )
            : this.state.availability.measure(newStart, newEnd);
        if (effort.sign <= 0) return this.#nonPositive(id);
        const resized = withFirstPlanned(entry, { ...firstPlanned, effort });
        const lastEnd = entry.planned.length > 1 ? scheduledEnd(entry) : newEnd;
        return this.#writePlacement(
            resized,
            span && this.#placementAt(resized, newStart, lastEnd),
            newStart,
        );
    }
}
