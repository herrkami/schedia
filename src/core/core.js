import { missedLatestOf } from './derived.js';
import { Emitter } from './events.js';
import { Planner } from './planner.js';
import { keptProblems, refusalOf, rejectionRefusal } from './refusal.js';
import { schedule } from './scheduler.js';
import { TimeSet } from '../time/time_set.js';
import { State, nowOf } from './state.js';

const DEPENDENCY_EDITS = new Set(['offset', 'depend', 'undepend', 'rewire']);

/** `changed` and the entries a dependency edit writes: their arrows change though their schedule may not. */
const withDependenciesEdited = (changed, edit, result) =>
    DEPENDENCY_EDITS.has(edit.type)
        ? new Set([...changed, ...result.changed])
        : changed;

export class Core {
    #events = new Emitter();
    #planner;
    #problems = [];
    #kept = keptProblems([]);

    constructor({ timeZone, now } = {}) {
        this.state = new State({ timeZone, now });
        this.#planner = new Planner(this.state);
    }

    /** The problems of the last `load`, granted `request` or `setNow`. */
    get problems() {
        return this.#problems;
    }

    #keep(problems) {
        this.#problems = problems;
        this.#kept = keptProblems(problems);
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
        this.#keep(problems);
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
        this.#keep(problems);
        const changed = new Set([...result.changed, ...scheduled]);
        this.#events.emit('change', { changed, problems });
        return { granted: true, changed };
    }

    /**
     * The edit clamped by `Planner#clamp`, the entries it would reschedule
     * (and those whose dependencies it edits) with their new `planned`, `scheduled`, `window` and `missedLatest`
     * (`missedLatestOf` on the preview), and its `refusal` (see `refusalOf`;
     * a rejected edit is refused with the rejection's instant and limit).
     * Changes nothing and emits no event.
     * @returns {{ granted: true, edit: object, entries: Map<string, { planned: object[], scheduled: object[], window: object, missedLatest: object | null }>, refusal: { cause: object } | null } | { granted: false, rejection: object, refusal: { cause: object } }}
     */
    preview(edit) {
        const clamped = this.#planner.clamp(edit);
        if (clamped.granted === false)
            return { ...clamped, refusal: rejectionRefusal(clamped) };
        const copy = this.state.copy();
        const planner = new Planner(copy);
        planner.setSnap(this.#planner.snapDuration);
        planner.setEffortFit(this.#planner.effortFit);
        const result = planner.apply(clamped.edit);
        if (!result.granted)
            return { ...result, refusal: rejectionRefusal(result) };
        // The real State's now, so entries differ only by the edit.
        const { changed, problems } = schedule(copy, this.now());
        const entries = new Map(
            [...withDependenciesEdited(changed, clamped.edit, result)].map(
                (id) => {
                    const entry = copy.entry(id);
                    const { planned, scheduled, window } = entry;
                    const missedLatest = missedLatestOf(copy, entry);
                    return [id, { planned, scheduled, window, missedLatest }];
                },
            ),
        );
        const refusal = refusalOf(
            copy,
            clamped.edit,
            problems,
            this.#kept,
            this.#planner.effortFit,
        );
        return { granted: true, edit: clamped.edit, entries, refusal };
    }

    /**
     * Sets now, or returns to the clock with null, and reschedules.
     * The change event carries `nowSet: true`, for the facade only: overdue
     * effort changes with now while `changed` stays empty.
     */
    setNow(instant) {
        this.state.now = instant;
        const { changed, problems } = schedule(this.state);
        this.#keep(problems);
        this.#events.emit('change', { changed, problems, nowSet: true });
        return { changed };
    }

    /** What gives way when limits leave a window empty: `'resolve'` (default; any other value) or `'flag'`; reschedules. */
    setConflicts(mode) {
        this.state.conflicts = mode === 'flag' ? 'flag' : 'resolve';
        const { changed, problems } = schedule(this.state);
        this.#keep(problems);
        this.#events.emit('change', { changed, problems });
        return { changed };
    }

    /** The set now, else the now of the last schedule run, else the clock. */
    now() {
        return nowOf(this.state);
    }

    snap(instant) {
        return this.#planner.snap(instant);
    }

    /** As `Planner#step`: with `dependencyKey`, in its dependency's offset's TimeSet. */
    step(instant, direction, dependencyKey) {
        return this.#planner.step(instant, direction, dependencyKey);
    }

    /** As `Planner#offsetAt`. */
    offsetAt(dependencyKey, instant) {
        return this.#planner.offsetAt(dependencyKey, instant);
    }

    setSnap(duration) {
        this.#planner.setSnap(duration);
    }

    /** What a `time` edit does to a task's effort: `'flag'` (default; any other value) or `'fit'`. */
    setEffortFit(mode) {
        this.#planner.setEffortFit(mode);
    }

    dependencyPairs() {
        return this.state.dependencyPairs();
    }

    dependencyLimits() {
        return this.state.dependencyLimits();
    }

    extent() {
        return this.state.extent();
    }
}
