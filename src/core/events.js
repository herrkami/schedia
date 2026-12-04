export class Emitter {
    #listeners = new Map();

    on(name, fn) {
        const set = this.#listeners.get(name) ?? new Set();
        set.add(fn);
        this.#listeners.set(name, set);
    }

    off(name, fn) {
        this.#listeners.get(name)?.delete(fn);
    }

    emit(name, payload) {
        for (const fn of [...(this.#listeners.get(name) ?? [])]) fn(payload);
    }
}
