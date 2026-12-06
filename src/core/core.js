import { Temporal } from '../time/temporal_utils.js';
import { Emitter } from './events.js';
import { Planner } from './planner.js';
import { schedule } from './scheduler.js';
import { TimeSet } from '../time/time_set.js';
import { State } from './state.js';

export class Core {
    #events = new Emitter();
    #planner;

    constructor({ timeZone, now } = {}) {
        this.state = new State({ timeZone, now });
        this.#planner = new Planner(this.state);
    }

    on(name, fn) {
        this.#events.on(name, fn);
    }

    off(name, fn) {
        this.#events.off(name, fn);
    }

    load({ timeZone, timeSets, availability, entries }) {
        this.state.timeZone = timeZone ?? this.state.timeZone;
        this.state.timeSets = timeSets ?? new Map();
        this.state.availability = availability ?? TimeSet.always;
        this.state.replaceAll(entries);
        const { problems } = schedule(this.state);
        this.#events.emit('change', {
            changed: new Set(entries.map((e) => e.id)),
            problems,
        });
        return { problems };
    }

    request(edit) {
        const result = this.#planner.apply(edit);
        if (!result.granted) {
            this.#events.emit('reject', { edit, rejection: result.rejection });
            return result;
        }
        const { changed: scheduled, problems } = schedule(this.state);
        const changed = new Set([...result.changed, ...scheduled]);
        this.#events.emit('change', { changed, problems });
        return { granted: true, changed };
    }

    /**
     * The edit clamped to its limit and the entries it would reschedule,
     * with their new values. Changes nothing and emits no event.
     */
    preview(edit) {
        // The real State's now, so entries differ only by the edit.
        const now = this.now();
        const clamped = this.#planner.clamp(edit, now);
        if (clamped.granted === false) return clamped;
        const copy = this.state.copy();
        const planner = new Planner(copy);
        planner.setSnap(this.#planner.snapDuration);
        const result = planner.apply(clamped.edit);
        if (!result.granted) return result;
        const { changed } = schedule(copy, now);
        const entries = new Map(
            [...changed].map((id) => {
                const { scheduled, latestEnd, slack, latestEndSetBy } =
                    copy.entry(id);
                return [id, { scheduled, latestEnd, slack, latestEndSetBy }];
            }),
        );
        return { granted: true, ...clamped, entries };
    }

    /** Sets now, or returns to the clock with null, and reschedules. */
    setNow(instant) {
        this.state.now = instant;
        const { changed, problems } = schedule(this.state);
        this.#events.emit('change', { changed, problems });
        return { changed };
    }

    /** The set now, else the now of the last schedule run, else the clock. */
    now() {
        return (
            this.state.now ?? this.state.scheduledAt ?? Temporal.Now.instant()
        );
    }

    snap(instant) {
        return this.#planner.snap(instant);
    }

    setSnap(duration) {
        this.#planner.setSnap(duration);
    }

    referencePairs() {
        return this.state.referencePairs();
    }

    extent() {
        return this.state.extent();
    }
}
