import { Emitter } from './events.js';
import { Planner } from './planner.js';
import { schedule } from './scheduler.js';
import { TimeSet } from '../time/time_set.js';
import { State } from './state.js';

export class Core {
    #events = new Emitter();
    #planner;

    constructor({ timeZone } = {}) {
        this.state = new State({ timeZone });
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
