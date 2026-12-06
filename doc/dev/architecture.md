# Architecture

tempogatchi is a fork of Frappe Gantt: an ES-module Gantt chart library in vanilla JavaScript, rendered as SVG, with all time handling in Temporal.

## Layers

```
spec layer  src/spec/     readable StateSpec / EntrySpec  ⇄  parsed entries
core        src/core/     State, Planner, Scheduler, snap; headless
render      src/render/   Chart and its components; knows the core, not the facade
facade      src/gantt.js  Gantt: options, view modes, controls, host events
time        src/time/     Temporal helpers and TimeSet; the only importer of temporal-polyfill
```

Imports point downward only: `core/` and `spec/` import `time/`; `render/` imports `time/` and `core/`; `gantt.js` imports all of them. The core never sees strings, only parsed entries (`Temporal.Instant`, `Temporal.Duration`, references).

Vocabulary: an **entry** is one chart row. Its `planned` PlannedSlots are what the user asked for (written by the Planner only); its `scheduled` ScheduledSlots are where it ends up (written by the Scheduler only). Problems are `{ code, message, ids }`; invalid input yields problems, never an exception.

## Components

### Spec layer: `src/spec/`

Converts between the readable, JSON-safe form and parsed entries.

- `parseState(spec)` → `{ timeZone, timeSets, availability, entries, problems }`; `formatState(state)` → `StateSpec`. Invalid entries and broken TimeSets are skipped and reported (`invalid-spec`, `unknown-time-set`, `time-set-cycle`); a broken `availability` falls back to `always`; an invalid `timeZone` falls back to UTC.
- `time_set.js`: `parseTimeSets(spec, timeZone)` / `formatTimeSets(timeSets, timeZone)`: the `timeSets` map of TimeSetSpecs (`{ weekly, timeZone? }`, `{ intervals }`, `{ union }`, `{ intersection }`, `{ difference }`); an operand is a named id, `'always'`, `'never'` or an inline TimeSetSpec.
- `parseEntry(spec, timeZone)` → `{ entry }` or `{ problem }`; `formatEntry(entry, timeZone)`.
- Entry fields: `id` (`/^[A-Za-z0-9_-]+$/`), `name`, `kind` (`'task'`, `'milestone'`, `'group'`), `progress` (0-100), `display`, and one PlannedSlot given inline (`effort`, `from`, `until`) or several in `planned: [...]`. Milestones and groups have exactly one PlannedSlot and no `effort` (internally zero).
- Bounds: `from` (earliest start) / `until` (latest end) take a time (any `Temporal` type, ISO string, plain date) or a reference `<id>[.start|.end][ (+|-) <duration>]` (`{ ref, at, offset }`; blanks around the sign required, bare `<id>` is `.end`, an offset in `mo` / `y` is `invalid-spec`); a list combines several. A task or milestone needs at least one `from` or `until` bound, a group both (`missing-bound` otherwise). `until` is exclusive like every end: a date-only `until` is the start of that day. `effort` is a positive duration (`'3h'`, `'1d 2h'`, `'PT3H'`).
- `values.js` holds the value converters (`parseTime`, `parseBound`, `formatBound`); `formatTime` and `formatEffort` live in `temporal_utils.js`, shared with the Scheduler's messages.

### Core: `src/core/`

`Core` facades State, Planner and Scheduler and emits `change` / `reject`. No DOM. `setNow(instant | null)` sets `State#now` and reschedules like an edit; `now()` is `state.now`, else `state.scheduledAt` (the now of the last schedule run), else the clock; the now line, the scroll range and `preview` all read it. `preview(edit)` clamps the edit, applies and schedules it on `State#copy()` and returns `{ edit, limit, entries }` (entries whose values would change) or the rejection; it changes nothing and emits no event.

- `State`: `timeZone` (default `DEFAULT_TIME_ZONE`, UTC), `timeSets` (`Map` of named TimeSets), `availability` (a TimeSet, default `TimeSet.always`) and `entries`, with `entry(id)`, `replaceAll`, `add`, `replace`, `remove`, `dependents(id)`, `referencePairs()` (`{ from, to }` pairs, the arrows; a self-reference draws none), `extent()`, and `order()`.
    - `order()` returns `{ order, cyclic, members, blocked }`: a topological order of the references; `members` are the entries in or between cycles, `blocked` the entries merely depending on them.
- `scheduledStart(entry)` / `scheduledEnd(entry)`: module functions (exported from `core/index.js`, not State methods) reading the first and last ScheduledSlot.
- `Planner`: the only writer of `planned` and `progress`. `apply(edit)` grants or rejects. `clamp(edit, now)` raises a `move` / `resize` start to its limit (latest `from` reference, or now for a task with no done effort) and keeps a resize one snap step long.
    - Edits:
        - `move { id, from }`: `from` an `Instant`
        - `resize { id, from?, end? }`: at least one, both `Instant`s; `effort` is `invalid-edit`; a missing one defaults to the span of `planned[0]`'s ScheduledSlots
        - `progress { id, progress }`: a finite number, clamped to 0-100
        - `add { entry }`, `update { id, entry }`: parsed entries; `update` cannot change the id
        - `remove { id }`: also drops the references to the removed entry from its dependents
    - `move` and `resize` snap `from`; `resize` also snaps `end` and changes `planned[0].effort` by the available time each given edge travels from the scheduled span (`availability.measure(from, end)` without a span).
    - By kind: `move` rewrites the fixed `from`; an entry without `from` (placed as late as possible) gets a fixed `until` at the new start plus its current scheduled span instead, a milestone without `from` one at the new instant. Milestones cannot be resized; groups can be neither moved nor resized (`invalid-edit`).
    - `snap(instant)` rounds to `snapDuration` (`setSnap`).

Rejections are `{ code, message, ids }`; `reject` events carry `{ edit, rejection }`.

| Code                                              | From      | When                                                                                                                                     |
| ------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `invalid-spec`                                    | facade    | an `EntrySpec`, `from`, `end`, `effort` (also with a calendar unit) or `progress` does not parse                                         |
| `invalid-option`                                  | facade    | the option `now` does not parse (load problem; the clock is used)                                                                        |
| `invalid-edit`                                    | Planner   | malformed edit: unknown type, missing or wrongly typed field, calendar-unit effort; a resize of a milestone, a move or resize of a group |
| `unknown-entry`, `duplicate-entry`, `unknown-ref` | Planner   | as named                                                                                                                                 |
| `cycle`                                           | Planner   | `add` / `update` would create a new cycle (existing ones are load problems)                                                              |
| `non-positive-effort`                             | Planner   | effort ≤ 0, also after snapping a resize (the Scheduler reports it for loaded entries)                                                   |
| `before-reference`                                | Planner   | a `move` / `resize` start before a `from` reference, offset included                                                                     |
| `unknown-time-set`                                | spec      | a TimeSet or `availability` names an unknown or dropped TimeSet; `ids`: owner, then the unknown id (`availability`: only the unknown id) |
| `time-set-cycle`                                  | spec      | TimeSets reference each other in a cycle (load problem)                                                                                  |
| `no-available-time`                               | Scheduler | an effort finds no available time within 10 years (load problem)                                                                         |
| `non-exact-effort`                                | Scheduler | a loaded entry has an effort in months or years (load problem)                                                                           |

- `schedule(state, now = state.now ?? Temporal.Now.instant())` (Scheduler): the only writer of `scheduled`, `latestEnd` (Instant | null), `latestEndSetBy` (`{ until: bound }` for the earliest own `until`, `{ dependent: id }` for a dependent's limit, else `null`; an own bound wins a tie, then the first in list order) and `slack` (Duration | null) on every entry; none of them is in the spec. `effortSplit` (`progress.js`) splits each PlannedSlot's effort into done and remaining effort, done effort consumed in PlannedSlot order. Placement by kind: a task with `from` from its earliest start with `availability.take` (one ScheduledSlot per Interval used), its remaining effort no earlier than now; a task without `from` backwards from its latest end with `availability.takeBefore`, its remaining effort moved forward to start at now when it would start before, its done part right before it; fully done PlannedSlots ignore now; an entry's PlannedSlots follow one another; a milestone at its earliest start, else its latest end (`start = end`); a group from its earliest start to its latest end, ignoring availability. Three phases over `state.order()`, none feeding an earlier one:
    1. Forward (reference order): earliest start and own latest end (fixed and resolved `until`) per PlannedSlot; each entry is placed against its own bounds so dependents can resolve. Bound problems come from here.
    2. Backward (reverse order): latest end including the limits of dependents' `from` references (`X.end`: the dependent's latest start minus the offset; `X.start`: X's first PlannedSlot must start by then, unless it has done effort), then the latest start of the remaining effort (`takeBefore`, ending by the next PlannedSlot's latest start). A dependent's `until` reference never limits its target. A limit that moves with its target (it derives from an `until` reference to the target or to an entry the target pushes through `from` references) is not imposed on it; the miss stays a `late` problem of the entry that set it. A group passes its fixed `until` and its dependents' limits to its `until` targets.
    3. Final placement (reference order): every entry placed again, entries without `from` at their full latest end, the others from re-resolved `from` bounds; placement problems come from here.

    Slack is `availability.measure` from the earliest start of the remaining effort (the latest of now, the earliest start, the previous PlannedSlot's end and the done part's end; without `from`, now and the previous remaining effort placed from its earliest start) to its latest start (negative when reversed; elapsed time for milestones; `null` without an earliest start or a latest end, for groups, fully done entries, cycle members and entries not placed; milestones ignore now; `latestEnd` is `null` for the latter two as well), the minimum over an entry's PlannedSlots. The rules are functions in `propagators.js` (`resolveReference`, `limitFromDependent`, `latestStart`, `slackBetween`, …), so a fixpoint loop could call them later. Every loop runs over a finite list or up to `SEARCH_LIMIT_YEARS`; cycles are reported, never followed. Returns `{ changed, problems }` (`changed` includes entries whose `latestEnd`, `latestEndSetBy` or `slack` changed) with problems `unknown-ref`, `non-exact-offset`, `missing-bound` (no usable bound on the placing side; no fallback to the other), `empty-group`, `non-positive-effort`, `non-exact-effort`, `no-available-time` (none found within 10 years), `late` (one per missed own `until` bound, naming it as the spec writes it, `describeBound`) and `cycle`. Dependents follow a later predecessor and return to their own `from` when it moves back.

    Modules: `scheduler.js` holds the three phases, slack and `schedule`; `placement.js` places one entry's PlannedSlots (`placeSequentially`: forward with `from`, backward without, fixed for milestones and groups); `bounds.js` names and checks bounds (`isFixed`, `describeBound`, `latestEndSetBy`, `lateProblems`), shared with the Planner.

- `snap(instant, duration, timeZone)`: calendar-aligned rounding by an ordered rule table (`snap.js`).
- `Emitter` (`events.js`): `on`, `off`, `emit`.

### Render: `src/render/`

#### Chart: visual layer

`Chart({ core, options, config, emit })` owns the DOM container, SVG and its layers, graphical configuration and rendering orchestration. Host events (`click`, `double_click`, `hover`) leave through `emit`. Components take the `Chart` and read entries from `chart.core`.

- SVG layers, bottom to top: `grid`, `arrow`, `progress`, `bar`.
- `refresh(changed)` moves the bars of the changed entries after a core `change`; `render()` rebuilds everything.
- Date limits (`options.bounds` → `dateLimits.minDate/maxDate`): absolute (`'2024-01-01'`) or relative to the entry extent (`'-2d'` before the earliest start, `'+5d'` after the latest end). `null` means no limits. Today they only clamp which grid elements are drawn, not how far the user can scroll.
- Scroll handling: `bindBufferScroll` (grid element lifecycle) and `bindScrollEvents` (current major label, adjust button, label auto-move).

#### Viewport: coordinate authority

- `dateToX(instant)`, `xToDate(px)`.
- Coordinates: `anchorDate` (earliest scheduled start, floored to the step unit) maps to `svgCenterPx` (at least 10 000). `fitRange` sizes the SVG at render so the extent, now and the bounds lie at least a container width inside it, at least 10 000 px per side; native scrolling stays untouched.
- Scale: `msPerPixel` from column width and step (`setScale`).
- Buffer policy: the pixel range `[scrollLeft − margin, scrollLeft + clientWidth + margin]` (margin = 2 × clientWidth) that should hold grid elements; `needsBufferUpdate` triggers when less than half a viewport of margin remains.

#### Grid

`shades.js` (pure helpers: shade rects, highlight resolution, merged re-render range) serves Grid and Bar; `progress.js` computes a bar's progress by effort. Background, rows, headers (major/minor labels), ticks, shades (unavailable time as `TimeSet.always.difference(availability)`, and one shade kind per `highlights` option, each with an optional label), now line (`.now-label` "now", at `core.now()`). Shades span the grid body below the header, are buffer-managed with the ticks, and are skipped when narrower than 1 px. Consumes buffer commands: `renderRange(start, end)`, `removeElementsOutsideDates(start, end)`. Owns the step and label formats of the view mode.

#### Bars

`Bars` owns the collection and drag state and binds drag, resize and progress events. During a drag it calls `core.preview` once per change of the snapped instant (or progress) and draws every previewed entry with `Bar#showPreview(values)` (the real entry with the previewed values over it; `null` returns to the real entry), so dependents move along and new lateness shows; while the preview is clamped, a `.drag-limit` line with a `.drag-limit-label` (the limit's bound by entry names, or `now`) and, for a reference, a `.cause-link` to the referenced edge stands in the dragged row. On release it sends the previewed edit as one request (`move` / `resize` / `progress`), none if the drag ends where it started, and returns every previewed bar the change did not redraw. `Bar` is purely visual: positions come from Viewport and it never mutates entries.

By kind: a task is a bar with progress; a milestone a square rotated into a diamond centred on its instant (no resize handles); a group a thin summary bar (`.group-bar`) with end caps, not draggable. Scheduling marks live in the `.scheduling-marks` group (`slack.js` holds the pure geometry, labels and hover texts): a `.slack` group when slack is positive, with a `.slack-line` from the bar's end to `latestEnd`, a `.slack-tick` at `latestEnd` and a `.slack-label` (`+2d slack`, removed when it does not fit the line); the class `critical` on the wrapper when slack ≤ 0 (outline colour `--g-critical-color`); and an `.overdue` group when the bar ends after `latestEnd` (`overdueFrom`), with an `.overdue-shade` from `latestEnd` to the bar's end, an `.overdue-label` inside it (`1d late`, hidden with `display: none` when it does not fit, shown again while a drag makes room) and an `.overdue-bound` line at `latestEnd` reaching above the bar with an `.overdue-bound-label` naming what sets it from `latestEndSetBy` by entry names (`until end of Draft + 2d` or `for Review`; `describeBound` with a `nameOf`). Hovering the overdue mark draws a dashed `.cause-link` from the bound line to the edge that sets it (the referenced edge, or a limiting dependent's start) and marks that bar `cause` (`--g-cause-color`). Each mark has a one-sentence hover text (`<name> can start up to 2d later without missing an until.`, `<name> ends 1d after its latest end (until Thu): shorten it or move it earlier.`); colours `--g-slack-line-color`, `--g-critical-color`, `--g-overdue-color`. While dragging, the bound line stays and the shade follows the bar's end.

#### Arrows, Popup

`Arrows` draws one arrow per `core.referencePairs()` pair. `Popup` shows entry details; the `popup` option and its action callbacks receive the `Chart`.

### Facade: `src/gantt.js`

`Gantt(wrapper, stateSpec, options)` creates the Core and the Chart, parses specs, and keeps options and view modes. Coordinates; does not implement.

- State: `setState(stateSpec)` (replace everything, returns `{ problems }`), `getState()` (`StateSpec`), `request(edit)` (the Planner's edit shapes, but `add` and `update` carry an `EntrySpec`, a partial `update` is merged onto the current entry, and `from` / `effort` may be spec values; returns `{ granted, ... }`).
- Chart: `updateOptions`, `changeViewMode`, `scrollToDate`, `scrollToNow`.
- Events (`on`, `off`): `change` (`{ changed, problems }`), `reject` (`{ edit, rejection }`), `click`, `double_click`, `hover`, `view_change`.
- Functional configuration: options (including `now`: an Instant or a time string in the State's time zone, passed to `core.setNow` before the first load and by `updateOptions` (`undefined` keeps now); `null` is the clock; an unparseable value is the problem `invalid-option` and the clock is used; and `highlights`, `[{ timeSet, color, label? }]` with ids from the State's `timeSets`), view mode, language, date format; view-mode select and today button (`renderControls`).

## Data flow

**Load:** spec → `parseState` (validates; invalid entries skipped with a problem) → `Core.load({ timeZone, timeSets, availability, entries })` (trusts them) → `schedule` → core `change` → the facade holds it (no `chart.refresh` while rebuilding) → `changeViewMode()` renders the chart → the facade emits `change`.

**Edit / drag:** `Bars` previews with `core.preview` → on drop `core.request(edit)` → Planner grants or rejects → granted: `schedule` → `change` (`changed` ids) → facade `chart.refresh(changed)` then emits `change`, or after `add` / `remove` / `update` a full render, then `change`; rejected: `reject` event; the previewed bars return to the State.

**Render:** Chart `setup()` (Viewport, Grid, Bars, Arrows) → `render()`: background → bars → arrows → initial buffer → `grid.renderRange` → now line.

**View mode change:** facade updates `config.view_mode`, step and core snap → `configureChart()` (Viewport scale and anchor, Grid step and formats) → full re-render.

**Scroll:** rAF-throttled `_onBufferScroll` → `viewport.needsBufferUpdate` → `viewport.updateBufferRange` → Grid removes elements outside the new range, renders the left/right deltas, clamped to date limits.

## Utilities

- `src/time/time_set.js`: `TimeSet`, an immutable lazy tree of weekly patterns, interval lists and union / intersection / difference nodes (`contains`, `intervals(from, to)`, `measure(from, to)`, `take(start, amount, limit)`, `takeBefore(end, amount, limit)`, its mirror filling backwards). `TimeSet.always` and `TimeSet.never` are the identities. Nothing is materialized; queries walk the tree for the requested range.
- `src/time/temporal_utils.js`: parsing with fallbacks, durations in short format (`1d`, `2h`, `30min`, compound `1d 2h`) or ISO 8601, arithmetic (`addDuration`, `durationBetween`, `floor`), relative offsets, multi-language formatting, `formatEffort` and `formatTime` (efforts, offsets and instants as specs write them). Re-exports `Temporal` from `temporal-polyfill`.
- `src/render/svg_utils.js`: SVG element creation, DOM helpers (`$`), animation.
- `src/render/view_modes.js`: view modes (Hour, Quarter Day, Half Day, Day, Week, Month, Year) and default options.

## Styling

`src/styles/`: `gantt.css` (layout and element styles, native CSS nesting) imports `theme.css` (color tokens as `--g-*` custom properties on `:root`). Each themed token is a `light-dark()` pair, resolved by the chart's `color-scheme`: inherited from the page, or forced with a `dark` / `light` class on the wrapper element.

## Build

Vite library build from `src/index.js` (exports `Gantt`, `Core` and the spec functions) → `dist/tempogatchi.es.js`, `dist/tempogatchi.umd.js`, `dist/tempogatchi.css`. ESLint and Prettier on `src/` and `test/`. Vitest unit tests in `test/`; renderer tests in `test/render/*.dom.test.js` run in happy-dom (`// @vitest-environment happy-dom`, helpers in `test/render/dom.js` stub the layout calls it lacks, such as `getBBox`). GitHub Actions (`.github/workflows/ci.yml`) runs lint, format check, tests and build on pushes to `master` and on pull requests.
