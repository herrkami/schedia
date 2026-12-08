import { createSVG } from './svg_utils';
import { limitHint } from './offsets.js';
import { entryNames } from './slack.js';

// Half the size of an edge arrow's head, px.
const ARROWHEAD = 4;

/**
 * The path of an edge arrow from `(x1, y1)` to `(x2, y2)`: it leaves
 * horizontally to the right and enters horizontally from the left, with arcs
 * of radius `curve` (shrunk to fit the rows). A target right of the source
 * is reached by an S-curve whose vertical run lies `margin` right of the
 * source (or midway); a target left of it, or less than two curves right,
 * by a loop: out to the right, `turn` px toward the target's row, back left
 * to `margin` left of the target, then to its row. `head` is the arrowhead's
 * half size.
 */
export function edgePath({ x1, y1, x2, y2, curve, margin, turn, head }) {
    const arrowHead = ` m ${-head} ${-head} l ${head} ${head} l ${-head} ${head}`;
    const dy = y2 - y1;
    if (dy === 0) return `M ${x1} ${y1} H ${x2}${arrowHead}`;
    const sign = Math.sign(dy);
    const radius = Math.min(curve, Math.abs(dy) / 4, margin / 2);
    const turnClockwise = sign > 0 ? 1 : 0;
    const arc = (sweep, dx) =>
        `a ${radius} ${radius} 0 0 ${sweep} ${dx * radius} ${sign * radius}`;
    const dx = x2 - x1;
    if (dx >= 2 * radius && dx >= 2 * curve) {
        const column = x1 + Math.min(margin, dx / 2);
        return `M ${x1} ${y1} H ${column - radius} ${arc(turnClockwise, 1)} V ${y2 - sign * radius} ${arc(1 - turnClockwise, 1)} H ${x2}${arrowHead}`;
    }
    const out = x1 + margin;
    const back = x2 - margin;
    const middle =
        y1 +
        sign * Math.min(Math.max(turn, 2 * radius), Math.abs(dy) - 2 * radius);
    return `M ${x1} ${y1} H ${out - radius} ${arc(turnClockwise, 1)} V ${middle - sign * radius} ${arc(turnClockwise, -1)} H ${back + radius} ${arc(1 - turnClockwise, -1)} V ${y2 - sign * radius} ${arc(1 - turnClockwise, 1)} H ${x2}${arrowHead}`;
}

/**
 * The path of a `latest` edge arrow from `(x1, y1)` to `(x2, y2)`: it leaves
 * horizontally to the right, turns toward the target's row `margin` right of
 * both points, and enters horizontally from the right, with arcs of radius
 * `curve` (shrunk to fit the rows). `head` is the arrowhead's half size.
 */
export function latestEdgePath({ x1, y1, x2, y2, curve, margin, head }) {
    const arrowHead = ` m ${head} ${-head} l ${-head} ${head} l ${head} ${head}`;
    const dy = y2 - y1;
    if (dy === 0) return `M ${x1} ${y1} H ${x2}${arrowHead}`;
    const sign = Math.sign(dy);
    const radius = Math.min(curve, Math.abs(dy) / 2);
    const sweep = sign > 0 ? 1 : 0;
    const arc = (dx) =>
        `a ${radius} ${radius} 0 0 ${sweep} ${dx * radius} ${sign * radius}`;
    const column = Math.max(x1, x2) + margin;
    return `M ${x1} ${y1} H ${column - radius} ${arc(1)} V ${y2 - sign * radius} ${arc(-1)} H ${x2}${arrowHead}`;
}

/**
 * Arrow - Renders a dependency arrow between two bars
 *
 * Visual layer only - queries bars for positions.
 */
export default class Arrow {
    /**
     * @param {Chart} chart - The owning chart
     * @param {Bar} fromBar - The bar of the dependency's entry
     * @param {Bar} toBar - The dependent bar
     */
    constructor(chart, fromBar, toBar) {
        this.chart = chart;
        this.fromBar = fromBar;
        this.toBar = toBar;

        this.calculatePath();
        this.draw();
    }

    calculatePath() {
        const { fromBar, toBar } = this;
        const padding = this.chart.options.padding;
        const curve = this.chart.options.arrow_curve;

        const from = fromBar.shape();
        const to = toBar.shape();

        // Start point: bottom center of fromBar, adjusted left if needed; a
        // milestone's diamond has only its tip there.
        let startX = from.x + from.width / 2;
        const startY = from.y + from.height;
        if (fromBar.entry.kind !== 'milestone') {
            const minStartX = from.x + padding;
            while (to.x < startX + padding && startX > minStartX) {
                startX -= 10;
            }
            startX -= 10;
        }

        // End point: left side of toBar (with arrowhead offset)
        const endX = to.x - 13;
        const endY = to.y + to.height / 2;

        // Direction: is fromBar below toBar?
        const fromIsBelowTo = fromBar.row > toBar.row;
        const clockwise = fromIsBelowTo ? 1 : 0;

        if (to.x <= from.x + padding) {
            // Complex path: need to go around
            this.path = this.computeComplexPath(
                startX,
                startY,
                endX,
                endY,
                padding,
                curve,
                fromIsBelowTo,
                clockwise,
                to,
            );
        } else {
            // Simple path: direct vertical then horizontal
            this.path = this.computeSimplePath(
                startX,
                startY,
                endX,
                endY,
                curve,
                fromIsBelowTo,
                clockwise,
            );
        }
    }

    computeComplexPath(
        startX,
        startY,
        endX,
        endY,
        padding,
        curve,
        fromIsBelowTo,
        clockwise,
        to,
    ) {
        let adjustedCurve = curve;
        let down1 = padding / 2 - adjustedCurve;

        if (down1 < 0) {
            down1 = 0;
            adjustedCurve = padding / 2;
        }

        const curveY = fromIsBelowTo ? -adjustedCurve : adjustedCurve;
        const down2 = to.y + to.height / 2 - curveY;
        const left = to.x - padding;

        return `
            M ${startX} ${startY}
            v ${down1}
            a ${adjustedCurve} ${adjustedCurve} 0 0 1 ${-adjustedCurve} ${adjustedCurve}
            H ${left}
            a ${adjustedCurve} ${adjustedCurve} 0 0 ${clockwise} ${-adjustedCurve} ${curveY}
            V ${down2}
            a ${adjustedCurve} ${adjustedCurve} 0 0 ${clockwise} ${adjustedCurve} ${curveY}
            L ${endX} ${endY}
            m -5 -5
            l 5 5
            l -5 5`;
    }

    computeSimplePath(
        startX,
        startY,
        endX,
        endY,
        curve,
        fromIsBelowTo,
        clockwise,
    ) {
        let adjustedCurve = curve;

        if (endX < startX + adjustedCurve) {
            adjustedCurve = endX - startX;
        }

        // Offset positions the vertical line endpoint so the arc lands at the right Y
        const offset = fromIsBelowTo
            ? endY + adjustedCurve
            : endY - adjustedCurve;

        return `
            M ${startX} ${startY}
            V ${offset}
            a ${adjustedCurve} ${adjustedCurve} 0 0 ${clockwise} ${adjustedCurve} ${adjustedCurve}
            L ${endX} ${endY}
            m -5 -5
            l 5 5
            l -5 5`;
    }

    draw() {
        this.element = createSVG('path', {
            d: this.path,
            'data-from': this.fromBar.entry.id,
            'data-to': this.toBar.entry.id,
        });
    }

    update() {
        this.calculatePath();
        this.element.setAttribute('d', this.path);
    }
}

/**
 * EdgeArrow - one arrow per dependency limit, from the edge it dependencies to the
 * edge it limits (or the outer end of that edge's offset bar); an `earliest`
 * arrow enters from the left, a `latest` one from the right. Reads the shown
 * edges of both bars, so it follows drags and glides.
 */
export class EdgeArrow {
    /**
     * @param {Chart} chart - The owning chart
     * @param {Bar} bar - The bar of the limited entry
     * @param {Bar} refBar - The bar of the anchored entry
     * @param {{ planned: number, edge: 'start' | 'end', list: 'earliest' | 'latest', limit: object }} dependency
     */
    constructor(chart, bar, refBar, dependency) {
        this.chart = chart;
        this.bar = bar;
        this.refBar = refBar;
        this.dependency = dependency;
        const isLatest = dependency.list === 'latest';
        [this.fromBar, this.toBar] = [refBar, bar];
        this.element = createSVG('path', {
            'data-from': this.fromBar.entry.id,
            'data-to': this.toBar.entry.id,
        });
        if (isLatest) this.element.classList.add('latest');
        createSVG('title', { append_to: this.element }).textContent =
            this.hint();
        this.update();
    }

    hint() {
        const { edge, list, limit } = this.dependency;
        const { entry } = this.bar;
        const nameOf = entryNames(this.chart.core.state);
        const { timeZone } = this.chart;
        return limitHint(entry, edge, list, limit, timeZone, nameOf);
    }

    /** The anchored end and the limited end, null while unscheduled. */
    points() {
        const { planned, edge, list, limit } = this.dependency;
        const own = this.bar.arrowEnd(planned, edge, list, limit);
        const refPlanned =
            limit.edge === 'start' ? 0 : this.refBar.entry.planned.length - 1;
        // Arrows leave to the right, so from a milestone's right tip.
        const refEdge =
            this.refBar.entry.kind === 'milestone' ? 'end' : limit.edge;
        const ref = this.refBar.arrowEnd(refPlanned, refEdge);
        if (!own || !ref) return null;
        return [ref, own];
    }

    update() {
        const points = this.points();
        const { padding, bar_height, arrow_curve } = this.chart.options;
        const route =
            this.dependency.list === 'latest' ? latestEdgePath : edgePath;
        const path = points
            ? route({
                  x1: points[0].x,
                  y1: points[0].y,
                  x2: points[1].x,
                  y2: points[1].y,
                  curve: arrow_curve,
                  margin: padding,
                  turn: (bar_height + padding) / 2,
                  head: ARROWHEAD,
              })
            : '';
        this.element.setAttribute('d', path);
    }
}
