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
import {
    anchorsOf,
    describeLimit,
    hasEarliestLimit,
    isFixed,
    isUsableGap,
    resolveAnchor,
} from './limits.js';
import { snap } from './snap.js';
import { plannedSpan } from './scheduled.js';
import { State } from './state.js';

const reject = (code, message, ids) => ({
    granted: false,
    rejection: { code, message, ids },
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
        default:
            return `unknown edit type ${edit.type}`;
    }
}

// `limits` with every fixed instant replaced by `instant`, anchors kept.
function withFixed(limits, instant) {
    const first = limits.findIndex(isFixed);
    const rest = limits.filter((limit) => !isFixed(limit));
    if (first < 0) return [instant, ...rest];
    return [...rest.slice(0, first), instant, ...rest.slice(first)];
}

const fixedOf = (limits) => limits.filter(isFixed);

// An edge whose earliest and latest lists hold the same fixed instants.
function isFixedLock({ earliest, latest }) {
    const [fixedEarliest, fixedLatest] = [fixedOf(earliest), fixedOf(latest)];
    return (
        fixedEarliest.length > 0 &&
        fixedEarliest.length === fixedLatest.length &&
        fixedEarliest.every((instant, i) => instant.equals(fixedLatest[i]))
    );
}

// `edge` with its fixed earliest limits replaced by `instant`, and its fixed
// latest ones too if the edge is a lock.
function withFixedEarliest(edge, instant) {
    const moved = { ...edge, earliest: withFixed(edge.earliest, instant) };
    if (isFixedLock(edge)) moved.latest = withFixed(edge.latest, instant);
    return moved;
}

const withoutAnchorsTo = (edge, id) => {
    const kept = (limits) =>
        limits.filter((limit) => isFixed(limit) || limit.ref !== id);
    return { earliest: kept(edge.earliest), latest: kept(edge.latest) };
};

const withLatestEnd = (planned, instant) => ({
    ...planned,
    end: { ...planned.end, latest: withFixed(planned.end.latest, instant) },
});

const withFirstPlanned = (entry, planned) => ({
    ...entry,
    planned: [planned, ...entry.planned.slice(1)],
});

/** The only writer of `planned` and `progress`; grants or rejects edits. */
export class Planner {
    snapDuration = Temporal.Duration.from('P1D');

    constructor(state) {
        this.state = state;
    }

    setSnap(duration) {
        this.snapDuration = duration;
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
        }
    }

    /**
     * The edit with the start of a `move` or `resize` raised to the latest
     * resolved anchor in the first start's `earliest` list, its cause, and a
     * resize kept at least one snap step long; instants come snapped. Now
     * stops nothing. Rejections that clamping cannot avoid come from `apply`.
     * @returns {{ edit: object, cause: { instant: Temporal.Instant, limit: object } | null } | { granted: false, rejection: object }}
     */
    clamp(edit) {
        const invalid = this.#invalid(edit);
        if (invalid) return invalid;
        if (edit.type !== 'move' && edit.type !== 'resize') {
            return { edit, cause: null };
        }
        const entry = this.state.entry(edit.id);
        const span =
            entry.planned[0] && plannedSpan(entry, entry.planned[0].id);
        const clamped = { ...edit };
        if (edit.from) clamped.from = this.snap(edit.from);
        if (edit.end) clamped.end = this.snap(edit.end);
        if (edit.type === 'resize' && !edit.end && span) {
            const latestStart = this.#step(span.end, -1);
            if (Temporal.Instant.compare(clamped.from, latestStart) > 0)
                clamped.from = latestStart;
        }
        let cause = null;
        const latestAnchor = clamped.from && this.#latestAnchor(entry);
        if (
            latestAnchor &&
            Temporal.Instant.compare(clamped.from, latestAnchor.instant) < 0
        ) {
            cause = latestAnchor;
            clamped.from = this.#snapNotBefore(latestAnchor.instant);
        }
        const start = clamped.from ?? span?.start;
        if (clamped.end && start) {
            const earliestEnd = this.#step(start, 1);
            if (Temporal.Instant.compare(clamped.end, earliestEnd) < 0)
                clamped.end = earliestEnd;
        }
        return { edit: clamped, cause };
    }

    /** @returns {{ instant: Temporal.Instant, limit: object } | null} the first on a tie */
    #latestAnchor(entry) {
        return this.#resolvedAnchors(entry).reduce(
            (latest, anchor) =>
                !latest ||
                Temporal.Instant.compare(anchor.instant, latest.instant) > 0
                    ? anchor
                    : latest,
            null,
        );
    }

    /**
     * The anchors in the first start's `earliest` list with the instants
     * they resolve to; unresolved ones are left out.
     * @returns {{ instant: Temporal.Instant, limit: object }[]}
     */
    #resolvedAnchors(entry) {
        const anchors = [];
        for (const limit of entry.planned[0]?.start.earliest ?? []) {
            if (isFixed(limit) || !isUsableGap(limit, this.state)) continue;
            const target = this.state.entry(limit.ref);
            const instant = target && resolveAnchor(target, limit, this.state);
            if (instant) anchors.push({ instant, limit });
        }
        return anchors;
    }

    // One snap step later (direction 1) or earlier (-1).
    #step(instant, direction) {
        const duration =
            direction < 0 ? this.snapDuration.negated() : this.snapDuration;
        return this.snap(addDuration(instant, duration, this.state.timeZone));
    }

    #snapNotBefore(instant) {
        const snapped = this.snap(instant);
        return Temporal.Instant.compare(snapped, instant) < 0
            ? this.#step(snapped, 1)
            : snapped;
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
        for (const { ref } of anchorsOf(entry)) {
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
                `anchors would form a cycle among ${created.join(', ')}`,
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
        const { availability } = this.state;
        return Temporal.Instant.compare(from, to) <= 0
            ? exactNanoseconds(availability.measure(from, to))
            : -exactNanoseconds(availability.measure(to, from));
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
                    start: withoutAnchorsTo(planned.start, entry.id),
                    end: withoutAnchorsTo(planned.end, entry.id),
                })),
            });
        }
        state.replaceAll(entries);
        return { granted: true, changed };
    }

    // `start` is snapped. A group follows its children; an entry without
    // earliest limits, placed as late as possible, is moved through its
    // fixed `end.latest`.
    #move(entry, start) {
        const { id } = entry;
        if (entry.kind === 'group') {
            return reject('invalid-edit', `invalid edit: ${id} is a group`, [
                id,
            ]);
        }
        if (hasEarliestLimit(entry)) return this.#reposition(entry, start);
        const [firstPlanned] = entry.planned;
        let end = start;
        if (entry.kind === 'task') {
            const span = plannedSpan(entry, firstPlanned.id);
            if (!span) {
                return reject(
                    'invalid-edit',
                    `invalid edit: ${id} has no scheduled span to keep`,
                    [id],
                );
            }
            end = addNanoseconds(
                start,
                nanosecondsBetween(span.start, span.end),
            );
        }
        this.state.replace(
            withFirstPlanned(entry, withLatestEnd(firstPlanned, end)),
        );
        return grant(id);
    }

    // `start` is snapped; `effort` stays if omitted.
    #reposition(entry, start, effort) {
        const { id } = entry;
        const [firstPlanned] = entry.planned;
        for (const { instant, limit } of this.#resolvedAnchors(entry)) {
            if (Temporal.Instant.compare(start, instant) < 0) {
                return reject(
                    'before-anchor',
                    `${id} cannot start before ${describeLimit(limit, this.state.timeZone)}`,
                    [id, limit.ref],
                );
            }
        }
        this.state.replace(
            withFirstPlanned(entry, {
                ...firstPlanned,
                start: withFixedEarliest(firstPlanned.start, start),
                effort: effort ?? firstPlanned.effort,
            }),
        );
        return grant(id);
    }

    // Changes planned[0]'s effort by the available time each dragged edge
    // travels, not by the span: a started task's span may hold a gap before
    // now. Without a span, the effort is the available time between the
    // edges. The given instants are snapped. An entry without earliest
    // limits, placed as late as possible, gets none and takes a new end as
    // its fixed `end.latest`.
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
        if (!hasEarliestLimit(entry)) {
            const resized = { ...firstPlanned, effort };
            this.state.replace(
                withFirstPlanned(
                    entry,
                    end ? withLatestEnd(resized, newEnd) : resized,
                ),
            );
            return grant(id);
        }
        if (from === undefined) {
            this.state.replace(
                withFirstPlanned(entry, { ...firstPlanned, effort }),
            );
            return grant(id);
        }
        return this.#reposition(entry, newStart, effort);
    }
}
