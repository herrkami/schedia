import {
    Temporal,
    addDuration,
    durationBetween,
} from '../time/temporal_utils.js';
import { snap } from './snap.js';
import { State, referencesOf, scheduledEnd, scheduledStart } from './state.js';

const reject = (code, message, ids) => ({
    granted: false,
    rejection: { code, message, ids },
});

const grant = (...ids) => ({ granted: true, changed: new Set(ids) });

const isFixed = (bound) => bound instanceof Temporal.Instant;
const isDuration = (value) => value instanceof Temporal.Duration;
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
            if (edit.from === undefined && edit.effort === undefined)
                return 'resize needs from or effort';
            if (edit.from !== undefined && !isFixed(edit.from))
                return 'resize from must be an Instant';
            if (edit.effort !== undefined && !isDuration(edit.effort))
                return 'resize effort must be a Duration';
            return null;
        default:
            return `unknown edit type ${edit.type}`;
    }
}

// `from` with every fixed instant replaced by `instant`, references kept.
function withFixedFrom(from, instant) {
    const first = from.findIndex(isFixed);
    const rest = from.filter((bound) => !isFixed(bound));
    if (first < 0) return [instant, ...rest];
    return [...rest.slice(0, first), instant, ...rest.slice(first)];
}

function withoutRefs(bounds, id) {
    return bounds.filter((bound) => isFixed(bound) || bound.ref !== id);
}

const withSlot = (entry, slot) => ({
    ...entry,
    planned: [slot, ...entry.planned.slice(1)],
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
            case 'resize':
                return this.#reposition(known, edit);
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
        if (
            entry.planned.length === 0 ||
            entry.planned.some((slot) => slot.effort.sign <= 0)
        ) {
            return this.#nonPositive(entry.id);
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
                planned: other.planned.map((slot) => ({
                    ...slot,
                    from: withoutRefs(slot.from, entry.id),
                    until: withoutRefs(slot.until, entry.id),
                })),
            });
        }
        state.replaceAll(entries);
        return { granted: true, changed };
    }

    #reposition(entry, { id, from, effort }) {
        const [slot] = entry.planned;
        if (effort && effort.sign <= 0) return this.#nonPositive(id);
        const start = from && this.snap(from);
        if (start) {
            for (const bound of slot.from) {
                if (isFixed(bound)) continue;
                const target = this.state.entry(bound.ref);
                if (!target) continue;
                const limit =
                    bound.at === 'start'
                        ? scheduledStart(target)
                        : scheduledEnd(target);
                if (limit && Temporal.Instant.compare(start, limit) < 0) {
                    return reject(
                        'before-reference',
                        `${id} cannot start before ${bound.ref}.${bound.at}`,
                        [id, bound.ref],
                    );
                }
            }
        }
        const begin = start ?? startOf(entry);
        const snappedEffort =
            effort && begin ? this.#snapEffort(begin, effort) : effort;
        if (snappedEffort && snappedEffort.sign <= 0)
            return this.#nonPositive(id);
        this.state.replace(
            withSlot(entry, {
                ...slot,
                from: start ? withFixedFrom(slot.from, start) : slot.from,
                effort: snappedEffort ?? slot.effort,
            }),
        );
        return grant(id);
    }

    // The effort from `start` to the snapped end of `start + effort`.
    #snapEffort(start, effort) {
        const { timeZone } = this.state;
        const end = this.snap(addDuration(start, effort, timeZone));
        return durationBetween(start, end, timeZone);
    }
}

// Where the entry starts now: its scheduled start, else its latest fixed `from`.
function startOf(entry) {
    const latest = (a, b) => (a && Temporal.Instant.compare(a, b) > 0 ? a : b);
    return (
        scheduledStart(entry) ??
        entry.planned[0].from.filter(isFixed).reduce(latest, undefined)
    );
}
