import Arrow from './arrow';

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
     * Create one arrow per reference pair and append to the arrow layer
     * @param {SVGElement} layer - The SVG layer to append arrows to
     */
    render(layer) {
        this.clear();

        for (const { from, to } of this.core.referencePairs()) {
            const fromBar = this.chart.bars.get(from);
            const toBar = this.chart.bars.get(to);
            if (!fromBar || !toBar) continue;

            const arrow = new Arrow(this.chart, fromBar, toBar);
            layer.appendChild(arrow.element);

            this._arrows.push(arrow);
        }

        // Map arrows to bars so bars can update them on move
        this._mapArrowsToBars();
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
