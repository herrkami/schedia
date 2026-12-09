import { $, createSVG } from '../render/svg_utils';
import { limitHint } from '../render/offsets.js';
import { entryNames } from '../render/slack.js';
import { inLimitMode } from './limit_mode.js';

// Half the size of the rubber band's arrowhead, px.
const BAND_HEAD = 4;
// Px from the pointer to the wiring label.
const LABEL_GAP = 8;

const sameEdge = (a, b) => a?.id === b?.id && a?.edge === b?.edge;

/** The dependency on `tail` of the `edge` (first start, last end) in `planned`, with its list. */
function wiredLimit(planned, edge, tail) {
    const limits = edge === 'start' ? planned[0].start : planned.at(-1).end;
    for (const list of ['earliest', 'latest']) {
        const limit = limits[list].find(
            (each) => each.ref === tail.id && each.edge === tail.edge,
        );
        if (limit) return { list, limit };
    }
    return null;
}

const centreOf = (circle) => ({
    x: Number(circle.getAttribute('cx')),
    y: Number(circle.getAttribute('cy')),
});

/** A dashed path from `from` to `to`, curved like an arrow leaving and entering sideways. */
function bandPath(from, to) {
    const pull = Math.max(20, Math.abs(to.x - from.x) / 2);
    const pointing = to.x >= from.x ? 1 : -1;
    return (
        `M ${from.x} ${from.y} C ${from.x + pull} ${from.y} ${to.x - pointing * pull} ${to.y} ${to.x} ${to.y}` +
        ` m ${-pointing * BAND_HEAD} ${-BAND_HEAD} l ${pointing * BAND_HEAD} ${BAND_HEAD} l ${-pointing * BAND_HEAD} ${BAND_HEAD}`
    );
}

/**
 * Wiring drags in the limit mode: from a bar's edge terminal onto another
 * edge adds a dependency (`depend`), from an arrow's tail or head terminal
 * onto another edge moves it (`rewire`), off the bars removes it
 * (`undepend`). While dragging, a rubber band runs from the tail to the
 * head, the target edge's terminal fills, a label says what the drop writes
 * and the preview shows what it moves.
 */
export default class Wiring {
    /**
     * @param {Chart} chart
     * @param {Function} request - (edit) requests an edit through the facade
     */
    constructor(chart, request) {
        this.chart = chart;
        this.request = request;
        this._state = null;
        this._onMove = (e) => this._move(e);
        this._onUp = (e) => this._end(e);
    }

    get active() {
        return this._state !== null;
    }

    /** @param {SVGElement} svg */
    bind(svg) {
        $.on(svg, 'mousedown', '.terminal', (e, terminal) => {
            if (!inLimitMode(this.chart) || e.button !== 0) return;
            e.preventDefault();
            e.stopPropagation();
            this._start(e, terminal);
        });
    }

    /** The point of `e` in the SVG's coordinates. @private */
    _point(e) {
        const svg = this.chart.$svg;
        const point = svg.createSVGPoint();
        point.x = e.clientX;
        point.y = e.clientY;
        return point.matrixTransform(svg.getScreenCTM().inverse());
    }

    /** @private */
    _start(e, terminal) {
        const { chart } = this;
        let grab;
        if (terminal.classList.contains('edge')) {
            const { id, edge } = terminal.dataset;
            grab = { moving: 'head', fixed: { id, edge }, arrow: null };
        } else {
            const arrow = chart.arrows.withTerminal(terminal);
            if (!arrow) return;
            const key = arrow.dependencyKey();
            const head = { id: key.id, edge: key.edge };
            const moving = terminal.dataset.end;
            grab = {
                moving,
                fixed: moving === 'head' ? key.ref : head,
                original: moving === 'head' ? head : key.ref,
                key,
                arrow,
            };
            arrow.element.classList.add('rewired');
            arrow.parts.classList.add('rewired');
        }
        chart.hidePopup();
        chart.$svg.classList.add('wiring');
        const layer = chart.layers.bar;
        this._state = {
            ...grab,
            from: centreOf(
                grab.arrow
                    ? grab.arrow.$terminals[
                          grab.moving === 'head' ? 'tail' : 'head'
                      ]
                    : terminal,
            ),
            targets: this._targets(grab.fixed.id),
            target: null,
            edit: null,
            granted: false,
            $band: createSVG('path', {
                class: 'wiring-band',
                append_to: layer,
            }),
            $label: createSVG('text', {
                class: 'wiring-label',
                append_to: layer,
            }),
        };
        document.addEventListener('mousemove', this._onMove);
        document.addEventListener('mouseup', this._onUp);
        this._move(e);
    }

    /**
     * The bars a drop can target, but those of `fixedId` (an entry cannot
     * depend on itself), each with its row's span and its shape widened by
     * the edge terminals, as they stand at the drag's start: the preview
     * may move a target away from under the pointer.
     */
    _targets(fixedId) {
        const { padding } = this.chart.options;
        return this.chart.bars
            .getAll()
            .filter(
                ({ entry }) =>
                    entry.id !== fixedId &&
                    entry.kind !== 'group' &&
                    !entry.display.invalid,
            )
            .map((bar) => {
                const box = bar.shape();
                const reach = bar.edgeTerminalAt('end').x - (box.x + box.width);
                return {
                    id: bar.entry.id,
                    top: bar.getY() - padding / 2,
                    bottom: bar.getY() + bar.getHeight() + padding / 2,
                    left: box.x - 2 * reach,
                    right: box.x + box.width + 2 * reach,
                    middle: box.x + box.width / 2,
                };
            });
    }

    /** The edge a drop at `point` targets: the nearer edge of the bar there. @private */
    _targetAt(point) {
        const bar = this._state.targets.find(
            ({ top, bottom, left, right }) =>
                point.y >= top &&
                point.y < bottom &&
                point.x >= left &&
                point.x <= right,
        );
        if (!bar) return null;
        return { id: bar.id, edge: point.x < bar.middle ? 'start' : 'end' };
    }

    /** @private */
    _move(e) {
        const state = this._state;
        if (!state) return;
        const point = this._point(e);
        const target = this._targetAt(point);
        if (!sameEdge(target, state.target)) this._aim(target);
        const [tail, head] =
            state.moving === 'head' ? [state.from, point] : [point, state.from];
        state.$band.setAttribute('d', bandPath(tail, head));
        state.$label.setAttribute('x', point.x + LABEL_GAP);
        state.$label.setAttribute('y', point.y - LABEL_GAP);
    }

    /** The edit a drop on `target` (null: off the bars) makes. @private */
    _editFor(target) {
        const { moving, fixed, key, original } = this._state;
        if (!key) {
            if (!target) return null;
            return { type: 'depend', ...target, ref: fixed };
        }
        if (!target) return { type: 'undepend', ...key };
        if (sameEdge(target, original)) return null;
        const to =
            moving === 'head'
                ? { head: target, tail: fixed }
                : { head: fixed, tail: target };
        return { type: 'rewire', ...key, to };
    }

    /** Previews the drop on `target` and labels it. @private */
    _aim(target) {
        const state = this._state;
        const { bars, core } = this.chart;
        this._markTarget(target);
        state.target = target;
        state.edit = this._editFor(target);
        const preview = state.edit && core.preview(state.edit);
        state.granted = Boolean(preview?.granted);
        bars.showPreview(state.granted ? preview : null, null);
        state.$label.classList.toggle(
            'refused',
            Boolean(preview && !preview.granted),
        );
        state.$label.textContent = this._label(state.edit, preview);
    }

    /** @private */
    _label(edit, preview) {
        if (!edit) return '';
        if (!preview.granted) return preview.rejection.message;
        const state = this._state;
        if (edit.type === 'undepend')
            return `Release to remove: ${state.arrow.hint()}`;
        const { core, timeZone } = this.chart;
        const head = edit.type === 'depend' ? edit : edit.to.head;
        const tail = edit.type === 'depend' ? edit.ref : edit.to.tail;
        const planned = preview.entries.get(head.id)?.planned;
        const wired = planned && wiredLimit(planned, head.edge, tail);
        if (!wired) return '';
        return limitHint(
            core.state.entry(head.id),
            head.edge,
            wired.list,
            wired.limit,
            timeZone,
            entryNames(core.state),
        );
    }

    /** @private */
    _markTarget(target) {
        const svg = this.chart.$svg;
        svg.querySelector('.terminal.target')?.classList.remove('target');
        if (!target) return;
        svg.querySelector(
            `.terminal.edge[data-id="${CSS.escape(target.id)}"][data-edge="${target.edge}"]`,
        )?.classList.add('target');
    }

    /** Drops: requests the edit previewed, if granted. @private */
    _end() {
        const state = this._state;
        if (!state) return;
        this._state = null;
        document.removeEventListener('mousemove', this._onMove);
        document.removeEventListener('mouseup', this._onUp);
        this._markTarget(null);
        state.$band.remove();
        state.$label.remove();
        this.chart.$svg.classList.remove('wiring');
        state.arrow?.element.classList.remove('rewired');
        state.arrow?.parts.classList.remove('rewired');
        this.chart.bars.endPreview([]);
        if (state.edit && state.granted) this.request(state.edit);
    }
}
