import Arrow, { EdgeArrow } from './arrow';

/**
 * Arrows - Collection manager for Arrow objects
 *
 * Manages arrow rendering.
 * Visual layer - no scheduling logic.
 */
export default class Arrows {
    /**
     * @param {Chart} chart - The owning chart
     */
    constructor(chart) {
        this.chart = chart;
        this.core = chart.core;
        this._arrows = [];
    }

    /**
     * Create the arrows (per dependency limit, or per dependency pair with `arrows: 'entries'`; group limits always per pair) and append to the arrow layer
     * @param {SVGElement} layer - The SVG layer to append arrows to
     */
    render(layer) {
        this.clear();

        const { state } = this.core;
        const byEntry = this.chart.options.arrows === 'entries';
        for (const { from, to } of this.core.dependencyPairs()) {
            if (!byEntry && state.entry(to).kind !== 'group') continue;
            const fromBar = this.chart.bars.get(from);
            const toBar = this.chart.bars.get(to);
            if (!fromBar || !toBar) continue;
            this.add(layer, new Arrow(this.chart, fromBar, toBar));
        }
        if (byEntry) return this._mapArrowsToBars();
        for (const dependency of this.core.dependencyLimits()) {
            const { id, limit } = dependency;
            if (id === limit.ref || state.entry(id).kind === 'group') continue;
            const bar = this.chart.bars.get(id);
            const refBar = this.chart.bars.get(limit.ref);
            if (!bar || !refBar) continue;
            this.add(layer, new EdgeArrow(this.chart, bar, refBar, dependency));
        }

        // Map arrows to bars so bars can update them on move
        this._mapArrowsToBars();
    }

    add(layer, arrow) {
        layer.appendChild(arrow.element);
        this._arrows.push(arrow);
    }

    _mapArrowsToBars() {
        for (const bar of this.chart.bars.getAll()) {
            bar.arrows = this._arrows.filter(
                (arrow) => arrow.fromBar === bar || arrow.toBar === bar,
            );
        }
    }

    /**
     * Clear all arrows
     */
    clear() {
        this._arrows = [];
    }
}
