import { Temporal } from '../time/temporal_utils.js';
import { TimeSet } from '../time/time_set.js';
import { dependencyLimitsOf, dependenciesOf } from './limits.js';

export const DEFAULT_TIME_ZONE = 'UTC';

/** The set now, else the now of the last schedule run, else the clock. */
export function nowOf(state) {
    return state.now ?? state.scheduledAt ?? Temporal.Now.instant();
}

export class State {
    constructor({
        timeZone = DEFAULT_TIME_ZONE,
        timeSets = new Map(),
        availability = TimeSet.always,
        now = null,
        conflicts = 'resolve',
    } = {}) {
        this.timeZone = timeZone;
        /** What gives way when limits leave a window empty: `'resolve'` (policy A) or `'flag'` (dependencies against own times). */
        this.conflicts = conflicts;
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
    // anchored id -> entries anchored to it, in display order
    #dependentsOf = new Map();
    // the same through dependencies in `earliest` lists only, which alone order
    #followersOf = new Map();

    #reindex() {
        this.#byId = new Map(this.entries.map((e) => [e.id, e]));
        this.#dependentsOf = this.#anchoredBy(dependenciesOf);
        this.#followersOf = this.#anchoredBy((entry) =>
            dependenciesOf(entry, ['earliest']),
        );
    }

    #anchoredBy(dependenciesOfEntry) {
        const anchoredBy = new Map();
        for (const entry of this.entries) {
            for (const { ref } of dependenciesOfEntry(entry)) {
                if (!this.#byId.has(ref)) continue;
                const list = anchoredBy.get(ref) ?? [];
                if (!list.includes(entry)) list.push(entry);
                anchoredBy.set(ref, list);
            }
        }
        return anchoredBy;
    }

    #followers(id) {
        return this.#followersOf.get(id) ?? [];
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

    /**
     * Entries in dependency order: after the entries their `earliest` dependencies
     * point to. Among the entries free to go next, one whose `latest`
     * dependencies point to entries not yet ordered waits for them, unless all
     * free entries wait.
     */
    order() {
        const waiting = new Map(this.entries.map((e) => [e, 0]));
        for (const list of this.#followersOf.values()) {
            for (const entry of list)
                waiting.set(entry, waiting.get(entry) + 1);
        }
        const ready = this.entries.filter((e) => waiting.get(e) === 0);
        const order = [];
        const ordered = new Set();
        const waitsForLatestDependency = (entry) =>
            dependenciesOf(entry, ['latest']).some(({ ref }) => {
                const target = this.#byId.get(ref);
                return target && target !== entry && !ordered.has(target);
            });
        while (ready.length > 0) {
            const free = ready.findIndex((e) => !waitsForLatestDependency(e));
            const [next] = ready.splice(Math.max(free, 0), 1);
            order.push(next);
            ordered.add(next);
            for (const follower of this.#followers(next.id)) {
                const left = waiting.get(follower) - 1;
                waiting.set(follower, left);
                if (left === 0) ready.push(follower);
            }
        }
        const cyclic = this.entries.filter((e) => !ordered.has(e));
        return { order, cyclic, ...this.#splitCyclic(cyclic) };
    }

    /**
     * Splits the unordered entries into those in or between cycles (`members`)
     * and entries merely depending on them (`blocked`, in dependency order).
     */
    #splitCyclic(cyclic) {
        const remaining = new Set(cyclic);
        const pruned = [];
        for (let again = true; again;) {
            again = false;
            for (const entry of [...remaining]) {
                if (this.#followers(entry.id).some((d) => remaining.has(d)))
                    continue;
                remaining.delete(entry);
                pruned.push(entry);
                again = true;
            }
        }
        return { members: [...remaining], blocked: pruned.reverse() };
    }

    dependencyPairs() {
        return [...this.#dependentsOf].flatMap(([from, list]) =>
            list
                .filter((entry) => entry.id !== from)
                .map((entry) => ({ from, to: entry.id })),
        );
    }

    /** Every dependency limit of every entry, with the id of its entry. */
    dependencyLimits() {
        return this.entries.flatMap((entry) =>
            dependencyLimitsOf(entry).map((dependency) => ({
                id: entry.id,
                ...dependency,
            })),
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
