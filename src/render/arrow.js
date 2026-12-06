import { createSVG } from './svg_utils';

/**
 * Arrow - Renders an anchor arrow between two bars
 *
 * Visual layer only - queries bars for positions.
 */
export default class Arrow {
    /**
     * @param {Chart} chart - The owning chart
     * @param {Bar} fromBar - The bar of the anchor's entry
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
