import {
    Temporal,
    addNanoseconds,
    isExactDuration,
    nanosecondsBetween,
} from '../time/temporal_utils.js';
import { resolveReference } from './propagators.js';
import { describeBound } from './scheduler.js';
import { snap } from './snap.js';
import { State, plannedSpan, referencesOf } from './state.js';

const reject = (code, message, ids) => ({
    granted: false,
    rejection: { code, message, ids },
});

const grant = (...ids) => ({ granted: true, changed: new Set(ids) });

const isFixed = (bound) => bound instanceof Temporal.Instant;
const isId = (value) => typeof value === 'string' && value !== '';
const isEntry = (value) => isId(value?.id) && Array.isArray(value.planned);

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

// `bounds` with every fixed instant replaced by `instant`, references kept.
function withFixed(bounds, instant) {
    const first = bounds.findIndex(isFixed);
    const rest = bounds.filter((bound) => !isFixed(bound));
    if (first < 0) return [instant, ...rest];
    return [...rest.slice(0, first), instant, ...rest.slice(first)];
}

function withoutRefs(bounds, id) {
    return bounds.filter((bound) => isFixed(bound) || bound.ref !== id);
}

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
        const malformed = malformation(edit);
        if (malformed) {
            const ids = isId(edit?.id) ? [edit.id] : [];
            return reject('invalid-edit', `invalid edit: ${malformed}`, ids);
        }
        const known = state.entry(edit.id);
        if (edit.type === 'add') {
            if (state.entry(edit.entry.id)) {
                return reject(
                    'duplicate-entry',
                    `entry ${edit.entry.id} already exists`,
                    [edit.entry.id],
                );
            }
        } else if (!known) {
            return reject('unknown-entry', `unknown entry ${edit.id}`, [
                edit.id,
            ]);
        }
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

    // `previous` is the entry being replaced, null for an addition.
    #write(entry, previous) {
        const { state } = this;
        for (const { ref } of referencesOf(entry)) {
            if (ref !== entry.id && !state.entry(ref)) {
                return reject(
                    'unknown-ref',
                    `${entry.id} references unknown entry ${ref}`,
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
                `references would form a cycle among ${created.join(', ')}`,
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
                    from: withoutRefs(planned.from, entry.id),
                    until: withoutRefs(planned.until, entry.id),
                })),
            });
        }
        state.replaceAll(entries);
        return { granted: true, changed };
    }

    // `start` is snapped. A group follows its children; a milestone or an
    // entry placed as late as possible is moved through its fixed `until`.
    #move(entry, start) {
        const { id } = entry;
        if (entry.kind === 'group') {
            return reject('invalid-edit', `invalid edit: ${id} is a group`, [
                id,
            ]);
        }
        const [firstPlanned] = entry.planned;
        if (firstPlanned.from.length > 0) return this.#reposition(entry, start);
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
            withFirstPlanned(entry, {
                ...firstPlanned,
                until: withFixed(firstPlanned.until, end),
            }),
        );
        return grant(id);
    }

    // `start` is snapped; `effort` stays if omitted.
    #reposition(entry, start, effort) {
        const { id } = entry;
        const [firstPlanned] = entry.planned;
        for (const bound of firstPlanned.from) {
            if (isFixed(bound)) continue;
            const target = this.state.entry(bound.ref);
            if (!target) continue;
            const limit = resolveReference(target, bound);
            if (limit && Temporal.Instant.compare(start, limit) < 0) {
                return reject(
                    'before-reference',
                    `${id} cannot start before ${describeBound(bound, this.state.timeZone)}`,
                    [id, bound.ref],
                );
            }
        }
        this.state.replace(
            withFirstPlanned(entry, {
                ...firstPlanned,
                from: withFixed(firstPlanned.from, start),
                effort: effort ?? firstPlanned.effort,
            }),
        );
        return grant(id);
    }

    // Sets planned[0] to the available time between the new start and end;
    // the given instants are snapped. The dragged edge moves: an entry placed
    // as late as possible keeps no `from` and takes a new end as its fixed
    // `until`.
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
        const effort = this.state.availability.measure(newStart, newEnd);
        if (effort.sign <= 0) return this.#nonPositive(id);
        if (firstPlanned.from.length === 0) {
            const until = end
                ? withFixed(firstPlanned.until, newEnd)
                : firstPlanned.until;
            this.state.replace(
                withFirstPlanned(entry, { ...firstPlanned, effort, until }),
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
