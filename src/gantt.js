import {
    Temporal,
    parseDuration,
    parseDurationString,
    tryParseDuration,
} from './time/temporal_utils';
import { Core } from './core/index.js';
import { Emitter } from './core/events.js';
import {
    formatEntry,
    formatState,
    parseEntry,
    parseState,
    parseTime,
    unknownTimeSetProblem,
} from './spec/index.js';

import Chart from './render/chart';
import { bindInput } from './input/index.js';

import { DEFAULT_OPTIONS, DEFAULT_VIEW_MODES } from './render/view_modes';

import './styles/gantt.css';

const PLANNED_SLOT_KEYS = ['effort', 'start', 'end'];
// Edits that can change rows or dependencies, so the whole chart is rebuilt.
const STRUCTURAL_EDITS = [
    'add',
    'remove',
    'update',
    'depend',
    'undepend',
    'rewire',
];

const invalidSpec = (message, ids) => ({
    rejection: { code: 'invalid-spec', message, ids },
});

/**
 * Turns a facade edit into a core edit: an `add` / `update` EntrySpec is
 * parsed, a partial `update` merged onto the current entry first; `from`, `end`
 * and `progress` values are parsed. Missing values are left to the
 * core.
 * @returns {{edit: object}|{rejection: object}}
 */
export function parseEdit(edit, state) {
    if (edit?.type === 'add' || edit?.type === 'update') {
        return parseEntryEdit(edit, state);
    }
    return parseEditValues(edit, state.timeZone);
}

function parseEntryEdit(edit, state) {
    let spec;
    if (edit.type === 'add') {
        spec = edit.entry;
    } else {
        const current = state.entry(edit.id);
        if (!current) return { edit: { type: 'update', id: edit.id } };
        const base = formatEntry(current, state.timeZone);
        if (edit.entry?.planned !== undefined) {
            for (const key of PLANNED_SLOT_KEYS) delete base[key];
        }
        spec = { ...base, ...edit.entry, id: edit.id };
    }
    const parsed = parseEntry(spec, state.timeZone);
    if (parsed.problem) {
        const { message, ids } = parsed.problem;
        return invalidSpec(message, ids);
    }
    const unknownTimeSet = unknownTimeSetProblem(parsed.entry, state.timeSets);
    if (unknownTimeSet) return { rejection: unknownTimeSet };
    return { edit: { ...edit, entry: parsed.entry } };
}

const REF_FORM = /^(.+)\.(start|end)$/;
const DEPENDENCY_EDITS = ['offset', 'depend', 'undepend', 'rewire'];

/** `<id>.<start|end>` as `{ id, edge }`; other values as they are, null for a malformed string. */
function parseEdgeRef(value) {
    if (typeof value !== 'string') return value;
    const match = REF_FORM.exec(value);
    return match && { id: match[1], edge: match[2] };
}

/** Parses `ref` and `to` (edges as `<id>.<start|end>`) and an offset edit's duration into `parsed`. */
function parseDependencyEdit(edit, parsed, ids) {
    if (edit.type === 'offset') {
        const offset =
            edit.offset instanceof Temporal.Duration
                ? edit.offset
                : tryParseDuration(edit.offset);
        if (!offset)
            return invalidSpec(`offset: invalid value ${edit.offset}`, ids);
        parsed.offset = offset;
    }
    const ref = parseEdgeRef(edit.ref);
    if (!ref) return invalidSpec(`ref: invalid value ${edit.ref}`, ids);
    parsed.ref = ref;
    if (edit.type !== 'rewire' || !edit.to) return undefined;
    const head = parseEdgeRef(edit.to.head);
    const tail = parseEdgeRef(edit.to.tail);
    if (!head || !tail) {
        return invalidSpec(
            `to: invalid value ${edit.to.head} ← ${edit.to.tail}`,
            ids,
        );
    }
    parsed.to = { head, tail };
    return undefined;
}

function parseEditValues(edit, timeZone) {
    const ids = typeof edit?.id === 'string' ? [edit.id] : [];
    const parsed = {};
    if (edit?.from !== undefined) {
        parsed.from = parseTime(edit.from, timeZone);
        if (!parsed.from) {
            return invalidSpec(`from: invalid value ${edit.from}`, ids);
        }
    }
    if (edit?.end !== undefined) {
        parsed.end = parseTime(edit.end, timeZone);
        if (!parsed.end) {
            return invalidSpec(`end: invalid value ${edit.end}`, ids);
        }
    }
    if (edit?.instant !== undefined) {
        parsed.instant = parseTime(edit.instant, timeZone);
        if (!parsed.instant) {
            return invalidSpec(`instant: invalid value ${edit.instant}`, ids);
        }
    }
    if (DEPENDENCY_EDITS.includes(edit?.type)) {
        const failed = parseDependencyEdit(edit, parsed, ids);
        if (failed) return failed;
    }
    if (edit?.progress !== undefined && !Number.isFinite(edit.progress)) {
        return invalidSpec('progress: must be a finite number', ids);
    }
    if (Object.keys(parsed).length === 0) return { edit };
    return { edit: { ...edit, ...parsed } };
}

/**
 * The option `now`: an Instant or a time string in `timeZone`; null, or a
 * value that does not parse (with a problem), means the clock.
 * @returns {{ instant: Temporal.Instant | null, problem?: object }}
 */
function parseNow(now, timeZone) {
    if (now === null) return { instant: null };
    const instant = parseTime(now, timeZone);
    if (instant) return { instant };
    return {
        instant: null,
        problem: {
            code: 'invalid-option',
            message: `now: invalid value ${now}`,
            ids: [],
        },
    };
}

/** Provisional facade: owns the core, the chart, options and view modes. */
export default class Gantt {
    #events = new Emitter();
    #loadProblems = [];
    // Set while a full render follows, so changed bars are not moved twice.
    #rebuilding = false;
    // A change held back until the full render after a rebuild.
    #pendingChange = null;

    constructor(wrapper, stateSpec, options) {
        this.config = {};
        this.core = new Core();
        this.core.on('change', ({ nowSet, ...payload }) => {
            const problems = [...this.#loadProblems, ...payload.problems];
            this.#loadProblems = [];
            const change = { ...payload, problems };
            if (this.#rebuilding) {
                this.#pendingChange = change;
                return;
            }
            if (this.chart.scrollRangeOutdated()) {
                this.#renderKeepingScroll();
            } else {
                // A new now changes overdue effort, not the schedule.
                this.chart.refresh(
                    nowSet
                        ? this.core.state.entries.map(({ id }) => id)
                        : payload.changed,
                );
            }
            this.#emit('change', change);
        });
        this.core.on('reject', (payload) => this.#emit('reject', payload));

        this.setupOptions(options);
        this.setupChart(wrapper);
        this.#load(stateSpec, options?.now);
        this.changeViewMode();
        this.#emitPendingChange();
        this.bindEvents();
    }

    setupChart(wrapper) {
        this.chart = new Chart({
            core: this.core,
            options: this.options,
            config: this.config,
        });
        this.chart.setupWrapper(wrapper);

        // Apply CSS variables to container
        const CSS_VARIABLES = {
            'grid-height': 'container_height',
            'bar-height': 'bar_height',
            'date-labels-minor-height': 'date_labels_minor_height',
            'date-labels-major-height': 'date_labels_major_height',
        };
        for (let name in CSS_VARIABLES) {
            let setting = this.options[CSS_VARIABLES[name]];
            if (setting !== 'auto')
                this.chart.$container.style.setProperty(
                    '--gv-' + name,
                    setting + 'px',
                );
        }
    }

    setupOptions(options) {
        this.original_options = options;
        if (options?.view_modes) {
            options.view_modes = options.view_modes.map((mode) => {
                if (typeof mode === 'string') {
                    const predefined_mode = DEFAULT_VIEW_MODES.find(
                        (d) => d.name === mode,
                    );
                    if (!predefined_mode)
                        console.error(
                            `The view mode "${mode}" is not predefined. Please define the view mode object instead.`,
                        );

                    return predefined_mode;
                }
                return mode;
            });
            // automatically set the view mode to the first option
            options.view_mode = options.view_modes[0];
        }
        this.options = { ...DEFAULT_OPTIONS, ...options };
        this.core.setEffortFit(this.options.effort_fit);
        this.#setConflicts(this.options.conflicts);

        this.config = { step: {} };
    }

    updateOptions(options) {
        this.setupOptions({ ...this.original_options, ...options });
        this.chart.options = this.options;
        this.chart.config = this.config;
        if (options?.now !== undefined) this.#setNow(options.now);
        this.changeViewMode(undefined, true);
        this.#emitPendingChange();
    }

    // Reschedules only for a new mode; holds the change like `#setNow`.
    #setConflicts(mode) {
        if (
            (mode === 'flag' ? 'flag' : 'resolve') === this.core.state.conflicts
        )
            return;
        this.#rebuilding = true;
        try {
            this.core.setConflicts(mode);
        } finally {
            this.#rebuilding = false;
        }
    }

    // Holds the change for the full render that follows.
    #setNow(now) {
        const { instant, problem } = parseNow(now, this.core.state.timeZone);
        if (problem) console.warn(problem.message, problem);
        this.#rebuilding = true;
        try {
            this.#loadProblems = problem ? [problem] : [];
            this.core.setNow(instant);
        } finally {
            this.#rebuilding = false;
        }
    }

    /** @param now the option `now`, see `parseNow`; undefined keeps now */
    #load(stateSpec, now) {
        const { timeZone, timeSets, availability, entries, problems } =
            parseState(stateSpec);
        const parsedNow = now === undefined ? null : parseNow(now, timeZone);
        if (parsedNow?.problem) problems.push(parsedNow.problem);
        for (const problem of problems) console.warn(problem.message, problem);
        this.#rebuilding = true;
        let scheduled;
        try {
            // Before the load problems are set, so that setNow's change does
            // not take them.
            if (parsedNow) this.core.setNow(parsedNow.instant);
            this.#loadProblems = problems;
            scheduled = this.core.load({
                timeZone,
                timeSets,
                availability,
                entries,
            });
        } finally {
            this.#rebuilding = false;
        }
        for (const problem of scheduled.problems)
            console.warn(problem.message, problem);
        return { problems: [...problems, ...scheduled.problems] };
    }

    /** Replaces the whole state; problems are reported, never thrown. */
    setState(stateSpec) {
        const result = this.#load(stateSpec);
        this.changeViewMode();
        this.#emitPendingChange();
        return result;
    }

    getState() {
        return formatState(this.core.state);
    }

    request(edit) {
        const parsed = parseEdit(edit, this.core.state);
        if (parsed.rejection) {
            this.#emit('reject', { edit, rejection: parsed.rejection });
            return { granted: false, rejection: parsed.rejection };
        }
        const structural = STRUCTURAL_EDITS.includes(edit?.type);
        this.#rebuilding = structural;
        let result;
        try {
            result = this.core.request(parsed.edit);
        } finally {
            this.#rebuilding = false;
        }
        if (result.granted && structural) {
            this.render(true);
            this.#emitPendingChange();
        }
        return result;
    }

    // Re-renders at the same scroll date; the anchor and range may change.
    #renderKeepingScroll() {
        const { viewport, $container } = this.chart;
        const savedDate = viewport.xToDate($container.scrollLeft);
        this.configureChart();
        this.render(true);
        $container.scrollLeft = this.chart.viewport.dateToX(savedDate);
    }

    changeViewMode(
        mode = this.options.view_mode,
        maintainScrollPosition = false,
    ) {
        if (typeof mode === 'string') {
            mode = this.options.view_modes.find((d) => d.name === mode);
        }

        // Save scroll position before changing
        let savedDate, savedScrollTo;
        if (maintainScrollPosition && this.chart.viewport) {
            savedDate = this.chart.viewport.xToDate(
                this.chart.$container.scrollLeft,
            );
            savedScrollTo = this.options.scroll_to;
            this.options.scroll_to = null;
        }

        this.options.view_mode = mode.name;
        this.config.view_mode = mode;
        this.updateViewMode(mode);
        this.configureChart();
        this.render();

        // Restore scroll position
        if (maintainScrollPosition && savedDate) {
            this.chart.$container.scrollLeft =
                this.chart.viewport.dateToX(savedDate);
            this.options.scroll_to = savedScrollTo;
        }

        this.#emit('view_change', { mode });
    }

    updateViewMode(mode) {
        let { value, unit } = parseDurationString(mode.step);
        this.config.step.interval = value;
        this.config.step.unit = unit;

        // Validate step duration
        if (value <= 0) {
            console.warn(
                `Invalid step duration: ${value} ${unit}. Using default step of 1 day.`,
            );
            this.config.step.interval = 1;
            this.config.step.unit = 'day';
        }

        this.config.step.column_width =
            this.options.column_width || mode.column_width || 45;

        // Validate column width
        if (this.config.step.column_width <= 0) {
            console.warn(
                `Invalid column width: ${this.config.step.column_width}. Using default value of 45.`,
            );
            this.config.step.column_width = 45;
        }

        this.config.header_height =
            this.options.date_labels_minor_height +
            this.options.date_labels_major_height +
            10;

        const snapAt = this.options.snap_at || mode.snap_at || '1d';
        let snap = parseDuration(snapAt === 'unit' ? mode.step : snapAt);
        if (snap.sign <= 0) {
            console.warn(
                `Snap "${snapAt}" is not positive, defaulting to 1 day`,
            );
            snap = Temporal.Duration.from({ days: 1 });
        }
        this.core.setSnap(snap);
    }

    configureChart() {
        this.chart.setup({
            columnWidth: this.config.step.column_width,
            stepInterval: this.config.step.interval,
            stepUnit: this.config.step.unit,
            viewMode: this.config.view_mode,
        });

        this.config.date_format =
            this.config.view_mode.date_format || this.options.date_format;
    }

    bindEvents() {
        bindInput(
            this.chart,
            (name, payload) => this.#emit(name, payload),
            (edit) => this.request(edit),
        );
    }

    render(skipScrollReset = false) {
        this.chart.$controls = null;
        this.chart.render();
        this.renderControls();

        if (!skipScrollReset) {
            this.scrollToDate(this.options.scroll_to);
        }
    }

    /**
     * Render global controls (view mode select, today button)
     * These are Gantt-level controls, not part of the chart visualization
     */
    renderControls() {
        if (!this.chart.$dateLabelsMajor) return;

        // Create or clear the controls container
        if (!this.chart.$controls) {
            this.chart.$controls = document.createElement('div');
            this.chart.$controls.classList.add('controls');
            this.chart.$dateLabelsMajor.prepend(this.chart.$controls);
        }
        this.chart.$controls.innerHTML = '';

        // View mode select
        if (this.options.view_mode_select) {
            const $select = document.createElement('select');
            $select.classList.add('viewmode-select');

            const $placeholder = document.createElement('option');
            $placeholder.selected = true;
            $placeholder.disabled = true;
            $placeholder.textContent = 'Mode';
            $select.appendChild($placeholder);

            for (const mode of this.options.view_modes) {
                const $option = document.createElement('option');
                $option.value = mode.name;
                $option.textContent = mode.name;
                if (mode.name === this.config.view_mode.name) {
                    $option.selected = true;
                }
                $select.appendChild($option);
            }

            $select.addEventListener('change', () => {
                this.changeViewMode($select.value, true);
            });
            this.chart.$controls.appendChild($select);
        }

        // Today button
        if (this.options.today_button) {
            const $todayButton = document.createElement('button');
            $todayButton.classList.add('today-button');
            $todayButton.textContent = 'Today';
            $todayButton.onclick = () => this.scrollToNow();
            this.chart.$controls.prepend($todayButton);
        }
    }

    scrollToDate(date) {
        this.chart.scrollToDate(date);
    }

    scrollToNow() {
        this.chart.scrollToNow();
    }

    /** Events: change, reject, click, double_click, hover, view_change. */
    on(name, fn) {
        this.#events.on(name, fn);
    }

    off(name, fn) {
        this.#events.off(name, fn);
    }

    #emitPendingChange() {
        const change = this.#pendingChange;
        this.#pendingChange = null;
        if (change) this.#emit('change', change);
    }

    #emit(name, payload) {
        this.#events.emit(name, payload);
    }
}

Gantt.VIEW_MODE = {
    HOUR: DEFAULT_VIEW_MODES[0],
    QUARTER_DAY: DEFAULT_VIEW_MODES[1],
    HALF_DAY: DEFAULT_VIEW_MODES[2],
    DAY: DEFAULT_VIEW_MODES[3],
    WEEK: DEFAULT_VIEW_MODES[4],
    MONTH: DEFAULT_VIEW_MODES[5],
    YEAR: DEFAULT_VIEW_MODES[6],
};
