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
        this._assignLanes();
        // Red arrows share trunks with others: drawn last, they stay visible.
        for (const arrow of this._arrows.filter(
            (arrow) => arrow.pushesCritical,
        ))
            this.add(layer, arrow, false);

        // Map arrows to bars so bars can update them on move
        this._mapArrowsToBars();
    }

    /**
     * Stacks the edge arrows into each edge: those entering below the bar in
     * lanes, the later anchor in the lane nearer the bar; the others spread
     * evenly over the bar's height, the later anchor of those from the left
     * higher up, of those from the right lower down, so they do not cross.
     */
    _assignLanes() {
        const edgeArrows = this._arrows.filter((arrow) => arrow.points);
        const points = new Map(
            edgeArrows.map((arrow) => [arrow, arrow.points()]),
        );
        const anchorX = (arrow) => points.get(arrow)?.anchorX ?? 0;
        const groups = Map.groupBy(
            edgeArrows,
            (arrow) =>
                `${arrow.bar.entry.id}.${arrow.dependency.edge}.${arrow.inward}`,
        );
        for (const group of groups.values()) {
            if (group[0].inward) {
                group
                    .sort((a, b) => anchorX(b) - anchorX(a))
                    .forEach((arrow, index) => (arrow.lane = index));
                continue;
            }
            const height = (arrow) =>
                points.get(arrow) && !arrow.forward(points.get(arrow))
                    ? anchorX(arrow)
                    : -anchorX(arrow);
            group
                .sort((a, b) => height(a) - height(b))
                .forEach(
                    (arrow, index) =>
                        (arrow.level = (index + 1) / (group.length + 1)),
                );
        }
        for (const arrow of edgeArrows) arrow.update();
    }

    /** The edge arrow whose offset handle is `handle`, if any. */
    withHandle(handle) {
        return this._arrows.find((arrow) => arrow.$handle === handle) ?? null;
    }

    /** The arrow whose offset section or offset handle is `element`. */
    withPart(element) {
        return (
            this._arrows.find(
                (arrow) =>
                    arrow.$handle === element || arrow.$section === element,
            ) ?? null
        );
    }

    /** The edge arrow whose tail or head terminal is `terminal`, if any. */
    withTerminal(terminal) {
        return (
            this._arrows.find((arrow) =>
                Object.values(arrow.$terminals ?? {}).includes(terminal),
            ) ?? null
        );
    }

    /** Appends the arrow to `layer`, or moves it to the end of it. */
    add(layer, arrow, isNew = true) {
        layer.appendChild(arrow.element);
        if (arrow.parts) layer.appendChild(arrow.parts);
        if (isNew) this._arrows.push(arrow);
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
        for (const arrow of this._arrows) {
            arrow.element.remove();
            arrow.parts?.remove();
        }
        this._arrows = [];
    }
}
