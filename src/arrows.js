import Arrow from './arrow';

/**
 * Arrows - Collection manager for Arrow objects
 *
 * Manages arrow rendering and lookup.
 * Visual layer - no scheduling logic.
 */
export default class Arrows {
    /**
     * @param {Gantt} gantt - Reference to the Gantt instance
     * @param {Core} core - Source of the dependencies
     */
    constructor(gantt, core) {
        this.gantt = gantt;
        this.core = core;
        this._arrows = [];
        this._byFromId = new Map();
        this._byToId = new Map();
    }

    /**
     * Create arrows for all dependencies and append to the arrow layer
     * @param {SVGElement} layer - The SVG layer to append arrows to
     */
    render(layer) {
        this.clear();

        for (const { from, to } of this.core.dependencies()) {
            const fromBar = this.gantt.chart.bars.get(from);
            const toBar = this.gantt.chart.bars.get(to);
            if (!fromBar || !toBar) continue;

            const arrow = new Arrow(this.gantt, fromBar, toBar);
            layer.appendChild(arrow.element);

            this._arrows.push(arrow);
            this._addToIndex(this._byFromId, from, arrow);
            this._addToIndex(this._byToId, to, arrow);
        }

        // Map arrows to bars so bars can update them on move
        this._mapArrowsToBars();
    }

    _addToIndex(map, key, arrow) {
        if (!map.has(key)) {
            map.set(key, []);
        }
        map.get(key).push(arrow);
    }

    _mapArrowsToBars() {
        for (const bar of this.gantt.chart.bars.getAll()) {
            bar.arrows = this._arrows.filter(
                (arrow) => arrow.fromBar === bar || arrow.toBar === bar,
            );
        }
    }

    /**
     * Get arrows originating from an entry
     * @param {string} id
     * @returns {Arrow[]}
     */
    getFrom(id) {
        return this._byFromId.get(id) || [];
    }

    /**
     * Get arrows pointing to an entry
     * @param {string} id
     * @returns {Arrow[]}
     */
    getTo(id) {
        return this._byToId.get(id) || [];
    }

    /**
     * Get all arrows connected to an entry (from or to)
     * @param {string} id
     * @returns {Arrow[]}
     */
    getConnected(id) {
        const from = this.getFrom(id);
        const to = this.getTo(id);
        return [...from, ...to];
    }

    /**
     * Get all arrows
     * @returns {Arrow[]}
     */
    getAll() {
        return this._arrows;
    }

    /**
     * Clear all arrows
     */
    clear() {
        this._arrows = [];
        this._byFromId.clear();
        this._byToId.clear();
    }

    get length() {
        return this._arrows.length;
    }

    /**
     * Update all arrows (recalculate paths)
     */
    updateAll() {
        for (const arrow of this._arrows) {
            arrow.update();
        }
    }

    /**
     * Iterate over all arrows
     * @param {Function} callback
     */
    forEach(callback) {
        this._arrows.forEach(callback);
    }
}
