# Architecture

tempogatchi is a fork of Frappe Gantt: an ES-module Gantt chart library in vanilla JavaScript, rendered as SVG, with all time handling in Temporal.

Sections marked **Target** describe intended structure the code does not reach yet.

## Components

```
Gantt                 src/index.js
├── Tasks             src/tasks.js      (Task, Tasks)
├── Scheduler         src/scheduler.js
└── Chart             src/chart.js
    ├── Viewport      src/viewport.js
    ├── Grid          src/grid.js
    ├── Bars          src/bars.js       (Bars, Bar in src/bar.js)
    ├── Arrows        src/arrows.js     (Arrows, Arrow in src/arrow.js)
    └── Popup         src/popup.js
```

The tree describes ownership, not visibility. Every component holds the Gantt instance and reaches others through it (`gantt.chart.viewport`, `gantt.scheduler`, …).

### Gantt — orchestrator

Coordinates; does not implement.

- Public API: `addTask`, `removeTask`, `updateTask`, `setTasks`, `getTasks`, `getTask`, `getBar`, `updateOptions`, `scrollToDate`, `scrollToNow`, `showPopup`, `hidePopup`, `on`, `off`.
- Functional configuration: options, view mode, language, date format, ignored dates (`config.ignored_function`, `config.ignored_dates`).
- Global controls: view-mode select and today button (`renderControls`).
- Event bus: `triggerEvent(name, args)` calls `options['on_' + name]`.

**Target:** temporal predicates `isIgnored(instant)` and `isHighlighted(instant)` live in Gantt, so Scheduler and Chart share them. Today Grid's `_isIgnored` reads `gantt.config` directly and holidays are resolved inside Grid.

### Tasks — data layer

Task storage, parsing, dependency graph. No visual or scheduling logic.

- `Task`: `uid`, `name`, `start`, `end` (`Temporal.Instant`), `duration` (`Temporal.Duration`), `progress`, `dependencies`, visual fields; `_original` keeps the user's input for `toSpec()` export. An explicit `end` at midnight is inclusive (`end: '2026-03-06'` covers March 6); an end computed from `duration` is exact.
- `Tasks`: `load`, `add`, `remove`, `update`, `get`, `getAll`, dependency queries (`getDependents`, `getAllDependentIds`, `getDependencies`), extent queries (`getExtent`, `getOldestStart`, `getLatestEnd`), `export`.

### Scheduler — temporal logic

Receives tasks and dates, returns dates. No DOM awareness.

- `getSnapPosition(dx)`: quantizes a pixel drag delta to the snap duration (bridges pixels and time).
- `commitDateChange(task, start, end)`, `commitProgressChange(task, progress)`: mutate with change detection, fire `date_change` / `progress_change`.
- `getAffectedTaskIds(id)`: dependency policy (`move_dependencies`).

**Target:** constraint resolution (dependents follow predecessors), durations that skip ignored periods, separation of user constraints from derived values. See the open proposal in [decisions.md](decisions.md#open-proposal-three-layer-task-model).

### Chart — visual layer

Owns the DOM container, SVG and its layers, graphical configuration, and rendering orchestration.

- SVG layers, bottom to top: `grid`, `arrow`, `progress`, `bar`.
- Date limits (`options.bounds` → `dateLimits.minDate/maxDate`): absolute (`'2024-01-01'`) or relative to the task extent (`'-2d'` before earliest start, `'+5d'` after latest end). `null` means no limits. Today they only clamp which grid elements are drawn, not how far the user can scroll.
- Scroll handling: `bindBufferScroll` (grid element lifecycle) and `bindScrollEvents` (current major label, adjust button, label auto-move).

#### Viewport — coordinate authority

- `dateToX(instant)`, `xToDate(px)`, `pxFromDuration`, `durationFromPx`, `pxBetweenDates`.
- Coordinates: `anchorDate` (earliest task start, floored to the step unit) maps to `svgCenterPx` (10 000). The SVG is a fixed `2 × svgCenterPx` wide; native scrolling stays untouched.
- Scale: `msPerPixel` from column width and step (`setScale`).
- Buffer policy: the pixel range `[scrollLeft − margin, scrollLeft + clientWidth + margin]` (margin = 2 × clientWidth) that should hold grid elements; `needsBufferUpdate` triggers when less than half a viewport of margin remains.

#### Grid

Background, rows, headers (major/minor labels), ticks, holiday and ignored-region highlights, current-date marker. Consumes buffer commands: `renderRange(start, end)`, `removeElementsOutsideDates(start, end)`. Owns the step interval and label formats of the view mode.

#### Bars

`Bars` owns the collection and drag state (`dragging`), binds drag/resize/progress events, and delegates mutations to Scheduler. `Bar` is purely visual: all positions come from Viewport; it never mutates task data.

#### Arrows, Popup

Dependency arrows indexed by source and target task; task detail popup.

## Data flow

**Render:** Gantt `configureChart()` → Chart `setup()` (Viewport, Grid, Bars, Arrows) → Chart `render()`: background → bars → arrows → initial buffer → `grid.renderRange` → current-date marker.

**Drag:** `Bars` drag handlers → `scheduler.getSnapPosition(dx)` → Bar updates position → on drop `Bar.computeStartEndFromPosition()` via `viewport.xToDate` → `scheduler.commitDateChange` for each of `scheduler.getAffectedTaskIds` → `date_change` event.

**View mode change:** Gantt updates `config.view_mode` and step → `configureChart()` (Viewport scale and anchor, Grid step and formats) → full re-render.

**Scroll:** rAF-throttled `_onBufferScroll` → `viewport.needsBufferUpdate` → `viewport.updateBufferRange` → Grid removes elements outside the new range, renders the left/right deltas, clamped to date limits.

## Utilities

- `src/temporal_utils.js`: parsing with fallbacks, durations in short format (`1d`, `2h`, `30min`, compound `1d 2h`) or ISO 8601, arithmetic (`add`, `diff`, `floor`), relative offsets, multi-language formatting. Re-exports `Temporal` from `temporal-polyfill`.
- `src/svg_utils.js`: SVG element creation, DOM helpers (`$`), animation.
- `src/defaults.js`: view modes (Hour, Quarter Day, Half Day, Day, Week, Month, Year) and default options.

## Styling

`src/styles/`: `gantt.css` (layout and element styles, native CSS nesting) imports `theme.css` (color tokens as `--g-*` custom properties on `:root`). Each themed token is a `light-dark()` pair, resolved by the chart's `color-scheme`: inherited from the page, or forced with a `dark` / `light` class on the wrapper element.

## Build

Vite library build from `src/index.js` → `dist/frappe-gantt.es.js`, `dist/frappe-gantt.umd.js`, `dist/frappe-gantt.css`. ESLint and Prettier on `src/` and `test/`. Vitest unit tests in `test/` (no DOM yet). GitHub Actions (`.github/workflows/ci.yml`) runs lint, format check, tests and build on pushes to `master` and on pull requests.
