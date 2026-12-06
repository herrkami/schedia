import { Temporal } from '../time/temporal_utils.js';
import { TimeSet } from '../time/time_set.js';

export const DEFAULT_TIME_ZONE = 'UTC';

export function scheduledStart(entry) {
    return entry.scheduled[0]?.start;
}

export function scheduledEnd(entry) {
    return entry.scheduled.at(-1)?.end;
}

/** First start and last end of the ScheduledSlots of one PlannedSlot. */
export function plannedSpan(entry, plannedId) {
    const scheduled = entry.scheduled.filter(
        (slice) => slice.planned === plannedId,
    );
    if (scheduled.length === 0) return undefined;
    return { start: scheduled[0].start, end: scheduled.at(-1).end };
}

export function referencesOf(entry) {
    const references = [];
    for (const planned of entry.planned) {
        for (const bound of [...planned.from, ...planned.until]) {
            if (!(bound instanceof Temporal.Instant)) {
                references.push({ ref: bound.ref, at: bound.at });
            }
        }
    }
    return references;
}

export class State {
    constructor({
        timeZone = DEFAULT_TIME_ZONE,
        timeSets = new Map(),
        availability = TimeSet.always,
        now = null,
    } = {}) {
        this.timeZone = timeZone;
        /** @type {Temporal.Instant | null} null: the clock at each schedule run */
        this.now = now;
        /** @type {Temporal.Instant | null} the now of the last schedule run */
        this.scheduledAt = null;
        this.timeSets = timeSets;
        this.availability = availability;
        this.entries = [];
        this.#reindex();
    }

    #byId = new Map();
    // referenced id -> entries referencing it, in display order
    #dependentsOf = new Map();

    #reindex() {
        this.#byId = new Map(this.entries.map((e) => [e.id, e]));
        this.#dependentsOf = new Map();
        for (const entry of this.entries) {
            for (const { ref } of referencesOf(entry)) {
                if (!this.#byId.has(ref)) continue;
                const list = this.#dependentsOf.get(ref) ?? [];
                if (!list.includes(entry)) list.push(entry);
                this.#dependentsOf.set(ref, list);
            }
        }
    }

    /**
     * Entries are shallow copies: scheduling the copy leaves the originals
     * untouched.
     */
    copy() {
        const copy = new State(this);
        copy.scheduledAt = this.scheduledAt;
        copy.replaceAll(this.entries.map((entry) => ({ ...entry })));
        return copy;
    }

    entry(id) {
        return this.#byId.get(id);
    }

    replaceAll(entries) {
        this.entries = [...entries];
        this.#reindex();
    }

    add(entry) {
        this.entries.push(entry);
        this.#reindex();
    }

    replace(entry) {
        const index = this.entries.findIndex((e) => e.id === entry.id);
        if (index < 0) return;
        this.entries[index] = entry;
        this.#reindex();
    }

    remove(id) {
        this.entries = this.entries.filter((e) => e.id !== id);
        this.#reindex();
    }

    dependents(id) {
        return [...(this.#dependentsOf.get(id) ?? [])];
    }

    order() {
        const waiting = new Map(this.entries.map((e) => [e, 0]));
        for (const list of this.#dependentsOf.values()) {
            for (const entry of list)
                waiting.set(entry, waiting.get(entry) + 1);
        }
        const ready = this.entries.filter((e) => waiting.get(e) === 0);
        const order = [];
        for (let i = 0; i < ready.length; i++) {
            order.push(ready[i]);
            for (const dependent of this.dependents(ready[i].id)) {
                const left = waiting.get(dependent) - 1;
                waiting.set(dependent, left);
                if (left === 0) ready.push(dependent);
            }
        }
        const placed = new Set(order);
        const cyclic = this.entries.filter((e) => !placed.has(e));
        return { order, cyclic, ...this.#splitCyclic(cyclic) };
    }

    /**
     * Splits the unordered entries into those in or between cycles (`members`)
     * and entries merely depending on them (`blocked`, in reference order).
     */
    #splitCyclic(cyclic) {
        const remaining = new Set(cyclic);
        const pruned = [];
        for (let again = true; again;) {
            again = false;
            for (const entry of [...remaining]) {
                if (this.dependents(entry.id).some((d) => remaining.has(d)))
                    continue;
                remaining.delete(entry);
                pruned.push(entry);
                again = true;
            }
        }
        return { members: [...remaining], blocked: pruned.reverse() };
    }

    referencePairs() {
        return [...this.#dependentsOf].flatMap(([from, list]) =>
            list
                .filter((entry) => entry.id !== from)
                .map((entry) => ({ from, to: entry.id })),
        );
    }

    extent() {
        let start = null;
        let end = null;
        for (const entry of this.entries) {
            for (const scheduledSlot of entry.scheduled) {
                if (
                    !start ||
                    Temporal.Instant.compare(scheduledSlot.start, start) < 0
                )
                    start = scheduledSlot.start;
                if (
                    !end ||
                    Temporal.Instant.compare(scheduledSlot.end, end) > 0
                )
                    end = scheduledSlot.end;
            }
        }
        return start && { start, end };
    }
}
