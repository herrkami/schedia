import { createSVG } from './svg_utils';
import {
    criticalLimitsOf,
    criticalDependenciesOf,
    scheduledEnd,
    scheduledStart,
    shiftByOffset,
} from '../core/index.js';
import { HANDLE_WIDTH, TERMINAL_RADIUS } from './bar.js';
import { createGradient } from './gradient.js';
import { limitHint, offsetHint, offsetLabel } from './offsets.js';
import { entryNames } from './slack.js';

// Half the size of an edge arrow's head, px.
const ARROWHEAD = 4;
// Px an edge arrow's tip stays clear of the edge or bound it points at.
const TIP_GAP = 3;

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

// Half the height of the tick at an offset section's anchor end, px.
const TICK = 4;
// Height of an offset handle, px.
const OFFSET_HANDLE_HEIGHT = 10;
// Px over which a critical arrow without offset section turns red before its tip.
const CRITICAL_FADE = 20;
// Px from a bar to the nearest lane below it, and from lane to lane (an
// arrow and its label).
const LANE_GAP = 6;
const LANE = 16;
// Px from an offset section to its label's baseline: above or below it.
const LABEL_ABOVE = 6;
const LABEL_BELOW = 13;
// Px along the arrow from its start to the tail terminal, and from its last
// point before the offset section or arrowhead back to the head terminal,
// clear of the offset handle on the arrowhead.
const TAIL_TERMINAL_AT = 6;
const HEAD_TERMINAL_BACK = 14;

/**
 * EdgeArrow - one arrow per dependency limit, from the anchored edge to the
 * bound it sets on the limited edge. The arrow ends at the anchor's x level
 * with the limited bar; from there the offset is a section to the bound,
 * with a tick at the anchor, labelled, and a dotted line runs on from the
 * bound to the edge. The offset handle sits on the arrowhead at the bound. An `inward` offset's
 * section would run through the bar, so its arrow enters below the bar, in
 * a lane (`lane`, set by Arrows) with its label below; others enter at the
 * height `level` (0 to 1, set by Arrows) of the bar, labelled above. Reads
 * the shown edges of both bars, so it follows drags and glides.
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
        this.level = 0.5;
        this.boundAt = null;
        this.lane = 0;
        [this.fromBar, this.toBar] = [refBar, bar];
        const { id, edge, list, limit } = dependency;
        this.element = createSVG('path', {
            'data-from': refBar.entry.id,
            'data-to': bar.entry.id,
        });
        if (list === 'latest') this.element.classList.add('latest');
        const dropped = chart.core.state.givenWay?.has(limit);
        if (dropped) this.element.classList.add('dropped');
        createSVG('title', { append_to: this.element }).textContent =
            this.hint() +
            (dropped ? ' It gives way to an own time (conflicts: flag).' : '');
        this.parts = createSVG('g', { class: 'dependency-offset' });
        // The arrow's route again, wider: hovered, it shows the terminals.
        this.$hover = createSVG('path', {
            class: 'dependency-hover',
            append_to: this.parts,
        });
        createSVG('title', { append_to: this.$hover }).textContent =
            this.hint() +
            ' Drag a ring onto another edge to move the dependency, or off the bars to remove it.';
        this.$section = createSVG('path', {
            class: `offset-section${dropped ? ' dropped' : ''}`,
            append_to: this.parts,
        });
        this.$continuation = createSVG('path', {
            class: 'offset-continuation',
            append_to: this.parts,
        });
        this.$label = createSVG('text', {
            class: 'offset-label',
            append_to: this.parts,
        });
        this.$label.textContent = offsetLabel(limit) ?? '';
        // A dependency on the critical path of the anchor's entry is red
        // throughout (see `Bar#drawPushedLate`).
        const { state } = chart.core;
        this.pushesCritical = criticalDependenciesOf(state, refBar.entry).has(
            limit,
        );
        if (this.pushesCritical) {
            this.element.classList.add('pushes-critical');
            this.parts.classList.add('pushes-critical');
        }
        // A limit that leaves the limited entry no slack after fades to red
        // at its tip, from the anchor (see `Bar#drawCritical`).
        if (
            criticalLimitsOf(chart.core.state, bar.entry).some(
                (critical) => critical.limit === limit,
            )
        ) {
            this.critical = createGradient(
                this.parts,
                { gradientUnits: 'userSpaceOnUse' },
                [
                    { offset: 0, class: 'critical-from' },
                    { offset: 1, class: 'critical-stop' },
                ],
            );
        }
        const { readonly, readonly_dates } = chart.options;
        if (!readonly && !readonly_dates) {
            this.$handle = createSVG('rect', {
                class: 'handle offset',
                width: HANDLE_WIDTH,
                height: OFFSET_HANDLE_HEIGHT,
                rx: 2,
                ry: 2,
                'data-id': id,
                'data-side': edge,
                'data-list': list,
                'data-ref': `${limit.ref}.${limit.edge}`,
                'data-dependency-side': limit.side,
                append_to: this.parts,
            });
            createSVG('title', { append_to: this.$handle }).textContent =
                offsetHint(
                    bar.entry,
                    edge,
                    list,
                    limit,
                    chart.timeZone,
                    entryNames(chart.core.state),
                ) + ' Double-click to remove the dependency.';
            this.$terminals = {};
            for (const end of ['tail', 'head'])
                this.$terminals[end] = createSVG('circle', {
                    r: TERMINAL_RADIUS,
                    class: `terminal arrow-end ${end}`,
                    'data-end': end,
                    append_to: this.parts,
                });
        }
        this.update();
    }

    /** The key of the dependency drawn: an `offset` edit without its offset. */
    dependencyKey() {
        const { id, edge, list, limit } = this.dependency;
        return {
            id,
            edge,
            list,
            ref: { id: limit.ref, edge: limit.edge },
            side: limit.side,
        };
    }

    hint() {
        const { edge, list, limit } = this.dependency;
        const { entry } = this.bar;
        const nameOf = entryNames(this.chart.core.state);
        const { timeZone } = this.chart;
        return limitHint(entry, edge, list, limit, timeZone, nameOf);
    }

    /** The px the offset reaches from the anchor, signed, at the anchor's scheduled instant. */
    offsetPx() {
        const { limit } = this.dependency;
        const ref = this.refBar.entry;
        const instant =
            limit.edge === 'start' ? scheduledStart(ref) : scheduledEnd(ref);
        if (!instant) return 0;
        const direction = limit.side === 'after' ? 1 : -1;
        const { state } = this.chart.core;
        const bound = shiftByOffset(instant, limit, state, direction);
        if (!bound) return 0;
        const toX = (at) => this.chart.viewport.dateToX(at);
        return toX(bound) - toX(instant);
    }

    /** Whether the limit is an `earliest` one, entering its edge from the left. */
    get fromLeft() {
        return this.dependency.list === 'earliest';
    }

    /**
     * Whether the offset lies inwards: the bound it sets lies on the far side
     * of the anchor from where the arrow enters (`earliest … before`,
     * `latest … after`).
     */
    get inward() {
        const offset = this.dependency.limit.offset;
        return (
            Boolean(offset?.sign) &&
            this.fromLeft === (this.dependency.limit.side === 'before')
        );
    }

    /**
     * Whether the arrow runs rightwards into its bound: so when the bound
     * lies after the anchor, and for a zero offset when it is `earliest`.
     */
    forward(points) {
        const offset = points.boundX - points.anchorX;
        return Math.abs(offset) >= 1 ? offset > 0 : this.fromLeft;
    }

    /**
     * Where the arrow leaves (a milestone's right tip), the anchor's x, the
     * bound's x, the limited edge's x and the y the arrow enters at. Null
     * while unscheduled.
     */
    points() {
        const { planned, edge, limit } = this.dependency;
        const ref = this.refBar.entry;
        const refPlanned = limit.edge === 'start' ? 0 : ref.planned.length - 1;
        const isMilestone = ref.kind === 'milestone';
        const from = this.refBar.arrowEnd(
            refPlanned,
            isMilestone ? 'end' : limit.edge,
        );
        const to = this.bar.arrowEnd(planned, edge);
        if (!from || !to) return null;
        const refBox = this.refBar.shape();
        const box = this.bar.shape();
        const anchorX = isMilestone ? refBox.x + refBox.width / 2 : from.x;
        const y = this.inward
            ? box.y + box.height + LANE_GAP + this.lane * LANE
            : box.y + box.height * this.level;
        return {
            from,
            anchorX,
            boundX: this.boundAt ?? anchorX + this.offsetPx(),
            edgeX: to.x,
            y,
        };
    }

    /**
     * Draws the offset as if its bound were at `x`, labelled `offset`, for
     * an offset drag; null draws it as scheduled again.
     */
    showBoundAt(x, offset = null) {
        this.boundAt = x;
        this.$label.textContent =
            offsetLabel({
                offset:
                    x === null ? this.dependency.limit.offset : offset?.abs(),
            }) ?? '';
        this.update();
    }

    update() {
        const points = this.points();
        const d = points ? this.path(points) : '';
        this.element.setAttribute('d', d);
        this.$hover.setAttribute('d', d);
        this.updateOffset(points);
        this.updateTerminals(points);
    }

    /**
     * Places the tail terminal just after the arrow leaves its anchor and
     * the head terminal a little before its offset section or arrowhead.
     */
    updateTerminals(points) {
        if (!this.$terminals || !points) return;
        // Not laid out (as in DOM tests): nothing to measure.
        if (!this.element.getTotalLength) return;
        const length = this.element.getTotalLength();
        const headLines = this.hasHead(points) ? 2 * ARROWHEAD * Math.SQRT2 : 0;
        const routeLength = length - headLines;
        for (const [end, along] of [
            ['tail', Math.min(TAIL_TERMINAL_AT, routeLength / 2)],
            [
                'head',
                Math.max(routeLength / 2, routeLength - HEAD_TERMINAL_BACK),
            ],
        ]) {
            const { x, y } = this.element.getPointAtLength(along);
            this.$terminals[end].setAttribute('cx', x);
            this.$terminals[end].setAttribute('cy', y);
        }
    }

    /** Whether the arrow itself ends in the arrowhead: no offset section, its bound at the edge. */
    hasHead({ anchorX, boundX, edgeX }) {
        return Math.abs(boundX - anchorX) < 1 && Math.abs(edgeX - boundX) < 1;
    }

    path(points) {
        const { from, anchorX, y } = points;
        const { padding, bar_height, arrow_curve } = this.chart.options;
        const route = this.forward(points) ? edgePath : latestEdgePath;
        const hasHead = this.hasHead(points);
        const pointing = this.forward(points) ? 1 : -1;
        return route({
            x1: from.x,
            y1: from.y,
            x2: hasHead ? anchorX - pointing * TIP_GAP : anchorX,
            y2: y,
            curve: arrow_curve,
            margin: padding,
            turn: (bar_height + padding) / 2,
            head: hasHead ? ARROWHEAD : 0,
        });
    }

    /** Places the offset section, its label, its handle and the dotted line to the edge. */
    updateOffset(points) {
        this.parts.style.display = points ? '' : 'none';
        if (!points) return;
        const { anchorX, boundX, edgeX, y } = points;
        const length = Math.abs(boundX - anchorX);
        const hasSection = length >= 1;
        if (this.critical) this.updateCritical(points, hasSection);
        // A run to `x` ending in an arrowhead, its tip TIP_GAP short of `x`.
        const headedRun = (fromX, x) => {
            const pointing = Math.sign(x - fromX);
            return `H ${x - pointing * TIP_GAP} m ${-pointing * ARROWHEAD} ${-ARROWHEAD} l ${pointing * ARROWHEAD} ${ARROWHEAD} l ${-pointing * ARROWHEAD} ${ARROWHEAD}`;
        };
        this.$section.setAttribute(
            'd',
            hasSection
                ? `M ${anchorX} ${y - TICK} V ${y + TICK} M ${anchorX} ${y} ${headedRun(anchorX, boundX)}`
                : '',
        );
        this.$continuation.setAttribute(
            'd',
            Math.abs(edgeX - boundX) >= 1
                ? `M ${boundX} ${y} ${headedRun(boundX, edgeX)}`
                : '',
        );
        const middle = (anchorX + boundX) / 2;
        this.$label.setAttribute('x', middle);
        this.$label.setAttribute(
            'y',
            this.inward ? y + LABEL_BELOW : y - LABEL_ABOVE,
        );
        this.$label.style.display =
            hasSection && this.$label.getBBox().width < length ? '' : 'none';
        if (!this.$handle) return;
        const x =
            boundX - (this.forward(points) ? 1 : -1) * (TIP_GAP + ARROWHEAD);
        this.$handle.setAttribute('x', x - HANDLE_WIDTH / 2);
        // Where an offset drag starts: the bound, not the handle on its head.
        this.$handle.dataset.boundX = boundX;
        this.$handle.setAttribute('y', y - OFFSET_HANDLE_HEIGHT / 2);
    }

    /**
     * Paints the offset section with the critical gradient from the anchor
     * to the bound; without a section, the last `CRITICAL_FADE` px before
     * the tip of the arrow itself.
     */
    updateCritical(points, hasSection) {
        const { anchorX, boundX, edgeX, y } = points;
        const { gradient, url } = this.critical;
        const tipX = hasSection ? boundX : edgeX;
        const pointing = this.forward(points) ? 1 : -1;
        const fromX = hasSection ? anchorX : tipX - pointing * CRITICAL_FADE;
        for (const [name, value] of Object.entries({
            x1: fromX,
            x2: tipX,
            y1: y,
            y2: y,
        }))
            gradient.setAttribute(name, value);
        this.$section.style.stroke = hasSection ? url : '';
        this.element.style.stroke = hasSection ? '' : url;
    }
}
