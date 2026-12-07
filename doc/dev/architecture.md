# Architecture

tempogatchi is a fork of Frappe Gantt: an ES-module Gantt chart library in vanilla JavaScript, rendered as SVG, with all time handling in Temporal.

## Layers

```
spec layer  src/spec/     readable StateSpec / EntrySpec  ⇄  parsed entries
core        src/core/     State, Planner, Scheduler, snap; headless
input       src/input/    pointer and scroll input: drags into edits, hovers, clicks, host events
render      src/render/   Chart and its components; draws only; knows the core, not the facade
facade      src/gantt.js  Gantt: options, view modes, controls, host events
time        src/time/     Temporal helpers and TimeSet; the only importer of temporal-polyfill
```

Imports point downward only: `core/` imports `time/`; `spec/` imports `time/` and `core/` (only `DEFAULT_TIME_ZONE`); `render/` imports `time/` and `core/`; `input/` imports `render/` and through it the rest, and nothing imports `input/` but `gantt.js`; `gantt.js` imports all of them. The core never sees strings, only parsed entries (`Temporal.Instant`, `Temporal.Duration`, anchors).

Vocabulary: an **entry** is one chart row. Its `planned` PlannedSlots are what the user asked for (written by the Planner only); its `scheduled` ScheduledSlots are where it ends up (written by the Scheduler only). Problems are `{ code, message, ids }`; invalid input yields problems, never an exception.

Three layers of data: **planned** (written by the user: effort and limits), **window** (computed: what can happen) and **scheduled** (computed: what will happen, a position inside the window). Terms:

- **edge**: the `start` or `end` of an entry or PlannedSlot.
- **limit**: one item in an edge's `earliest` or `latest` list: a time or an anchor.
- **anchor**: a limit relative to another entry's edge: `{ after | before: '<id>.start|end', gap? }`.
- **gap**: a non-negative exact duration between an anchor and the edge, in calendar time or in a named TimeSet (`gap: { duration, in }`).
- **window**: per edge, the earliest and latest instant all limits allow.
- **cause**: what sets one side of a window: an own limit (`{ limit }`), another entry's edge (`{ id, edge }`) or nothing (`null`); also what stops a drag.
- **conflict**: limits that leave a window empty, named by the limits involved (problem `conflict`).
- **slack before / slack after**: an estimate, without guarantee, of how far a drag can move the bar earlier / later (`slackOf`). **Critical** means slack after is zero or negative.
- **earliest allowed start / latest allowed end**: where the Scheduler's resolved limits let the entry start / end, anchors resolved against scheduled edges (`allowedEdgesOf`); the latest allowed end includes the window's latest end.
- **scheduling**: the Scheduler step that computes an entry's `scheduled` slots from its resolved limits (`scheduleEntry`).
- **late**: an edge scheduled after a latest limit it should keep.
- **overdue effort**: remaining effort scheduled before now. Now is never a limit: it only flags.

## Components

### Spec layer: `src/spec/`

Converts between the readable, JSON-safe form and parsed entries.

- `parseState(spec)` → `{ timeZone, timeSets, availability, entries, problems }`; `formatState(state)` → `StateSpec`. Invalid entries and broken TimeSets are skipped and reported (`invalid-spec`, `unknown-time-set`, `time-set-cycle`); a broken `availability` falls back to `always`; an invalid `timeZone` falls back to UTC.
- `time_set.js`: `parseTimeSets(spec, timeZone)` / `formatTimeSets(timeSets, timeZone)`: the `timeSets` map of TimeSetSpecs (`{ weekly, timeZone? }`, `{ intervals }`, `{ union }`, `{ intersection }`, `{ difference }`); an operand is a named id, `'always'`, `'never'` or an inline TimeSetSpec.
- `parseEntry(spec, timeZone)` → `{ entry }` or `{ problem }`; `formatEntry(entry, timeZone)`.
- Entry fields: `id` (`/^[A-Za-z0-9_-]+$/`), `name`, `kind` (`'task'`, `'milestone'`, `'group'`), `progress` (0-100), `display`, and one PlannedSlot given inline (`effort`, `start`, `end`) or several in `planned: [...]`. Milestones and groups have exactly one PlannedSlot and no `effort` (internally zero). `from`, `until` and the `<id>.end + 2d` syntax are gone: `invalid-spec` names the new fields.
- Edge specs: `start` and `end` are `{ earliest?, latest? }` or `{ at }` (a lock: `earliest` and `latest` the same; `at` beside either is `invalid-spec`); each value is one limit or a list. A limit is a time (any `Temporal` type, ISO string, plain date; a date-only value is the start of that day) or an anchor: the object `{ after: 'design.end', gap: '1d' }` / `{ before: 'launch.start', gap: { duration: '1d', in: 'office' } }`, or a string (`'design.end'`, `'1d after design.end'`, `'1d before launch.start'`; a bare id is `.end` after `after` and `.start` after `before`). A gap defaults to zero and must be non-negative and exact (`non-exact-gap` otherwise); an unknown `in` is `unknown-time-set`. `after` in `earliest` means E ≥ A + gap, `before` E ≥ A − gap; in `latest`, E ≤ A + gap and E ≤ A − gap. A task or milestone needs at least one limit on some edge, a group limits on both (`missing-limit`). `effort` is a positive duration (`'3h'`, `'1d 2h'`, `'PT3H'`). `formatState` writes the string form where it suffices, else the object form.
- `values.js` holds the value converters (`parseLimit`, `formatLimit`, …); `formatTime` and `formatEffort` live in `temporal_utils.js`, shared with the core's messages.

### Core: `src/core/`

`Core` facades State, Planner and Scheduler and emits `change` / `reject`. No DOM. `setNow(instant | null)` sets `State#now` and reschedules like an edit; `now()` is `state.now`, else `state.scheduledAt` (the now of the last schedule run), else the clock; the now line, the scroll range and `preview` all read it. `preview(edit)` clamps the edit, applies and schedules it on `State#copy()` and returns `{ edit, entries, refusal }` (the clamped edit, the entries `schedule` reports as changed, each with its `planned`, `scheduled`, `window` and `missedLatest`, the `missedLatestOf` on the copy, and the refusal of the edit, `{ cause: { instant, limit } }` or null, see `refusal.js`) or the rejection with its refusal; it changes nothing and emits no event.

- `State`: `timeZone` (default `DEFAULT_TIME_ZONE`, UTC), `timeSets` (`Map` of named TimeSets), `availability` (a TimeSet, default `TimeSet.always`) and `entries`, with `entry(id)`, `replaceAll`, `add`, `replace`, `remove`, `dependents(id)`, `anchorPairs()` (`{ from, to }` pairs from anchors in both lists, the arrows; a self-anchor draws none), `extent()`, and `order()`.
    - `order()` returns `{ order, cyclic, members, blocked }`: a topological order of the anchors in `earliest` lists (an anchor in a `latest` list never forms a cycle; it only makes an entry wait for its target when others are free to go first); `members` are the entries in or between cycles, `blocked` the entries merely depending on them.
- `scheduledStart(entry)` / `scheduledEnd(entry)`: module functions (exported from `core/index.js`, not State methods) reading the first and last ScheduledSlot.
- `Planner`: the only writer of `planned` and `progress`. `apply(edit)` grants or rejects. `clamp(edit)` returns `{ edit }`: the instants snapped and a resize kept one snap step long; it stops nothing. `step(instant, direction, anchorKey?)` is one snap step later or earlier; given an `anchorKey` (`{ id, edge, list, ref }`, a `gap` edit without its gap) whose anchor's gap is in a TimeSet, one snap step of that TimeSet's time, snapped. `gapAt(anchorKey, instant)` is the gap that puts the edge the anchor limits at `instant` with the gap's outer end kept (`Bar`'s gap bar end), measured in the gap's TimeSet or calendar time, negative past that end. `Core#step` and `Core#gapAt` pass them on; `findAnchor` (`limits.js`) finds the anchor an anchor key names. Preview entries include a `gap` edit's entry even when its schedule does not change, so its gap bar redraws.
    - Edits:
        - `move { id, from }`: `from` an `Instant`
        - `resize { id, from?, end? }`: at least one, both `Instant`s; `effort` is `invalid-edit`; a missing one defaults to the span of `planned[0]`'s ScheduledSlots
        - `gap { id, edge, list, ref, gap }`: `edge` is `'start'` (of the first PlannedSlot) or `'end'` (of the last), `list` `'earliest'` or `'latest'`, `ref` the anchored edge `{ id, edge }` and `gap` a `Duration`; writes the gap of that anchor, keeping its time set (`gapIn`) and the placement. `unknown-anchor` when the edge's list has no such anchor, `non-exact-gap` for months or years, `invalid-edit` for a negative gap (with the anchor as `limit` and the anchor at gap zero as `instant`)
        - `progress { id, progress }`: a finite number, clamped to 0-100
        - `add { entry }`, `update { id, entry }`: parsed entries; `update` cannot change the id
        - `remove { id }`: also drops the anchors to the removed entry from its dependents
    - `move` and `resize` snap `from`; `resize` also snaps `end` and changes `planned[0].effort` by the available time each given edge travels from the scheduled span (`availability.measure(from, end)` without a span).
    - By kind: `move` writes the `placement` that puts the entry at the new start (`+` from `allowedEdgesOf`'s earliest allowed start for an entry scheduled forward, `-` from its latest allowed end, the new end keeping the available time of the span; zero is `null`) and keeps every limit. `resize` changes the effort and writes the placement the same way for the edge the entry is scheduled from. Without that side, an entry without any limit gets a fixed `start.earliest` at the new start and no placement; one with limits that do not resolve (or are not scheduled yet) is `invalid-edit`. A move with no available time to keep its span is `no-available-time`. Milestones cannot be resized; groups can be neither moved nor resized (`invalid-edit`).
    - `snap(instant)` rounds to `snapDuration` (`setSnap`).
    - `setMoveWrites(mode)`: what a `move` writes, `'placement'` (default; any other value) or `'gap'`: the gap of the own anchor that sets the earliest allowed start (latest allowed end for an entry scheduled from its end) changes so that the kept placement puts the entry where it was moved (measured in the gap's TimeSet or calendar time); below zero is `outside-slack` with that anchor and the instant where its gap is zero. When an own time or no own limit sets that edge, the move writes the placement. `Core#setMoveWrites` passes it on, also to the preview's Planner; the facade option `move_writes` sets it.

Rejections are `{ code, message, ids }`; `reject` events carry `{ edit, rejection }`.

| Code                                              | From                     | When                                                                                                                                     |
| ------------------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `invalid-spec`                                    | facade                   | an `EntrySpec`, a limit, `effort` (also with a calendar unit) or `progress` does not parse                                               |
| `invalid-option`                                  | facade                   | the option `now` does not parse (load problem; the clock is used)                                                                        |
| `invalid-edit`                                    | Planner                  | malformed edit: unknown type, missing or wrongly typed field, calendar-unit effort; a resize of a milestone, a move or resize of a group |
| `unknown-entry`, `duplicate-entry`, `unknown-ref` | Planner                  | as named                                                                                                                                 |
| `unknown-anchor`                                  | Planner                  | a `gap` edit names an anchor the edge's list does not have                                                                               |
| `cycle`                                           | Planner, Scheduler       | `add` / `update` would create a new cycle among `earliest` anchors; existing ones are load problems (members unscheduled)                |
| `non-positive-effort`                             | Planner                  | effort ≤ 0, also after snapping a resize (the Scheduler reports it for loaded entries)                                                   |
| `outside-slack`                                   | Planner                  | a `move` / `resize` would write a placement below zero; `limit`: where the slack ends, or `null`                                         |
| `unknown-time-set`                                | spec, Scheduler          | a TimeSet, `availability` or a gap's `in` names an unknown or dropped TimeSet; `ids`: owner, then the unknown id                         |
| `time-set-cycle`                                  | spec                     | TimeSets reference each other in a cycle (load problem)                                                                                  |
| `no-available-time`                               | Planner, Scheduler       | an effort finds no available time within 10 years (load problem); a move whose span finds none after its new start                       |
| `non-exact-effort`                                | Scheduler                | a loaded entry has an effort in months or years (load problem)                                                                           |
| `non-exact-gap`                                   | spec, Planner, Scheduler | a gap in months or years                                                                                                                 |
| `missing-limit`                                   | spec, Scheduler          | a task or milestone with no limit to schedule it, a group without limits on both edges                                                   |
| `conflict`                                        | Scheduler                | limits that leave a window empty: `limits conflict: <limits by describeLimit>`, `ids` the entries involved                               |
| `late`                                            | Scheduler                | an edge scheduled after one of its own `latest` limits, one problem per missed limit, dropped conflict anchors included                  |
| `overdue-effort`                                  | Scheduler                | remaining effort before now: `<id> has 2d of remaining effort before now` (whole minutes; none under a minute)                           |
| `empty-group`, `unknown-ref`                      | Scheduler                | a group ending before it starts; an anchor to an unknown entry                                                                           |

- `schedule(state, now = state.now ?? Temporal.Now.instant())` (Scheduler): the only writer of `scheduled`, `window` and `resolvedLimits`; nothing else it computes is stored. `resolvedLimits` holds per PlannedSlot the instants it scheduled by (`earliestStart`, `earliestEnd`, `endLatest`), `setBy` (the limit behind each). `window` is `{ start: { earliest, latest, earliestCause, latestCause }, end: { … } }` for an entry's first PlannedSlot start and last end (instants or `null`). `now` only marks overdue effort and is recorded as `state.scheduledAt`. Two steps:
    1. `computeWindows` (`windows.js`): the earliest pass applies the pushing rules (own `earliest` limits, `earliest` anchors, effort and PlannedSlot sequence) in one sweep in anchor order; the latest pass applies the pulling rules (own `latest` limits, anchors in `latest` lists, effort in both directions: `start.latest ≤ end.latest − effort` and, for tasks and milestones, `end.latest ≤ start.latest + effort`; sequence, and an `earliest` anchor pulling its target) in Bellman-Ford sweeps from a horizon. Effort and gaps are measured in availability and their TimeSets (`availability.js`: `takeAfter`, `takeBefore`, `shiftInAvailableTime`). Conflict policy A: earliest limits win, latest limits give way, so an anchor in a `latest` list never pushes its target later. A latest that keeps dropping lies behind a conflict cycle: the problem `conflict` is reported, the `latest` anchors in the cycle are dropped and the pass rerun; each is then `late` against its own limit.
    2. `scheduleEntry` (`schedule_entry.js`) schedules each entry in anchor order: forward from the latest of its resolved `start.earliest` and `end.earliest` limits when it has one on its first start or last end (with only the last end's, the PlannedSlots are taken back to back backward from that end to find the first start), else backward from the earliest of its window's `end.latest` and its resolved own `end.latest` limits, so an entry with only a `start.latest` ends its effort after it (an entry with neither is `missing-limit`); a task's done effort comes first and its remaining effort directly after, nothing moves to now; PlannedSlots follow one another; a milestone sits at one instant; a group spans from the latest of its resolved start limits to the earliest of its resolved end `latest` limits, not before its end `earliest` limits, ignoring availability. Anchors resolve against scheduled edges (`limits.js`: `resolveAnchor`, `shiftByGap`); an anchor in a `latest` list to an entry not yet scheduled uses that window's latest. `late` is checked after all entries are scheduled.

    Returns `{ changed, problems }` (`changed`: entries whose `window` or `missedLatestOf` changed, and for entries whose `scheduled` changed every entry whose `slackOf` may read them (`slackReadersOf`: them, the entries anchored to them or by them, and whatever pushes these through `earliest` anchors), everything a chart draws from the schedule, so a late mark follows a moved anchor target; causes and missed limits compare by limit identity). Every loop is over a finite list or bounded by `SEARCH_LIMIT_YEARS` and an update cap; cycles are reported, never followed.

    Modules: `limits.js` (anchor and gap helpers, `describeLimit`), `windows.js` (the passes), `schedule_entry.js` (`scheduleEntry`, `lateProblems`, `missedEndLatest`), `scheduler.js` (`schedule`), `derived.js` (helpers below), `scheduled.js` (`scheduledStart`, `scheduledEnd`, `plannedSpan`, `isScheduledForward`), `propagators.js` (`SEARCH_LIMIT_YEARS`, `earliestOf`, `latestOf`), `progress.js` (`effortSplit`: done and remaining effort, done consumed in PlannedSlot order).

- Derived helpers (`derived.js`, exported from `core/index.js` with `describeLimit`; computed on demand, never stored):
    - `allowedEdgesOf(state, entry)` → `{ earliestAllowedStart, latestAllowedEnd }`, each `{ instant, limit }` (the limit that sets it) or `null`, from `entry.resolvedLimits` and the entry's current PlannedSlots (an edited effort moves the earliest allowed start of an entry scheduled from its earliest end); the latest end's `limit` is `null` where another entry's edge sets it; `null` for groups and before the first schedule.
    - `slackOf(state, entry)` → `{ before, after }` Durations (the entry's available time, elapsed time for a milestone, for every distance; negative when reversed; `null` per side without a limit), or `null` for groups and unscheduled entries. The edges moving with the entry: its own and those its usable `earliest` anchors push, transitively (a task or milestone whole, a group only its anchored edges); `latest` anchors between moving edges don't count. `after`: the least distance from a moving edge to its `latest` limits. `before`: the least of the distance from the earliest allowed start and the distances of edges not moving to their `latest` anchors on moving edges. Not used per drag step.
    - `overdueEffortOf(state, entry, now?)` → Duration or `null`: per PlannedSlot, ScheduledSlot time before now beyond its done effort; tasks only.
    - `missedLatestOf(state, entry)` → `{ instant, limit }` or `null`: the earliest own end `latest` limit the scheduled end misses (dropped conflict anchors included), the same rule as `late`.
- `snap(instant, duration, timeZone)`: calendar-aligned rounding by an ordered rule table (`snap.js`).
- `Emitter` (`events.js`): `on`, `off`, `emit`.

### Render: `src/render/`

#### Chart: visual layer

`Chart({ core, options, config })` owns the DOM container, SVG and its layers, graphical configuration and rendering orchestration. Components take the `Chart` and read entries from `chart.core`. Render binds no events; `input/` calls its draw methods.

- SVG layers, bottom to top: `grid`, `arrow`, `progress`, `bar`.
- `refresh(changed)` moves the bars of the changed entries after a core `change`; `render()` rebuilds everything.
- Date limits (`options.bounds` → `dateLimits.minDate/maxDate`): absolute (`'2024-01-01'`) or relative to the entry extent (`'-2d'` before the earliest start, `'+5d'` after the latest end). `null` means no limits. Today they only clamp which grid elements are drawn, not how far the user can scroll.
- Scroll upkeep, called by `input/`: `updateBuffer` (grid element lifecycle), `updateCurrentMajorLabel`, `updateAdjust` (shows the adjust button and sets `adjustTargetPx`), `moveLabels`.

#### Viewport: coordinate authority

- `dateToX(instant)`, `xToDate(px)`.
- Coordinates: `anchorDate` (earliest scheduled start, floored to the step unit) maps to `svgCenterPx` (at least 10 000). `fitRange` sizes the SVG at render so the extent, now and the bounds lie at least a container width inside it, at least 10 000 px per side; native scrolling stays untouched.
- Scale: `msPerPixel` from column width and step (`setScale`).
- Buffer policy: the pixel range `[scrollLeft − margin, scrollLeft + clientWidth + margin]` (margin = 2 × clientWidth) that should hold grid elements; `needsBufferUpdate` triggers when less than half a viewport of margin remains.

#### Grid

`shades.js` (pure helpers: shade rects, highlight resolution, merged re-render range) serves Grid and Bar; `progress.js` computes a bar's progress by effort. Background, rows, headers (major/minor labels), ticks, shades (unavailable time as `TimeSet.always.difference(availability)`, and one shade kind per `highlights` option, each with an optional label), now line (`.now-label` "now", at `core.now()`). Shades span the grid body below the header, are buffer-managed with the ticks, and are skipped when narrower than 1 px. Consumes buffer commands: `renderRange(start, end)`, `removeElementsOutsideDates(start, end)`. Owns the step and label formats of the view mode.

#### Bars

`Bars` owns the collection and draws previews and cause links. `showPreview(preview, draggedId, cause)` draws every previewed entry with `Bar#showPreview(values)` (the real entry with the previewed values over it, its late mark from the preview's `missedLatest`; `null` returns to the real entry), so dependents move along and new lateness shows, measured against the previewed anchor targets; while a refusal stands, a `.drag-limit` line at the `cause` instant with a `.drag-limit-label` (the cause's limit by entry names via `describeLimit`; none without the cause's instant or limit) and, for an anchor (`lateLimitEdge`), a `.cause-link` to the referenced edge stands in the dragged row. `endPreview(redrawn)` returns every previewed bar the change did not redraw; `showCause` / `hideCause` draw and remove a `.cause-link`. `Bar` is purely visual: positions come from Viewport and it never mutates entries.

By kind: a task is a bar with progress; a milestone a square rotated into a diamond centred on its instant (no resize handles); a group a thin summary bar (`.group-bar`) with end caps, not draggable. Scheduling marks live in the `.schedule-marks` group (`slack.js` holds the pure geometry, labels and hover texts; the bar reads `slackOf`, `missedLatestOf` and `overdueEffortOf` from the core, `missedLatestOf` once per draw and passed to `lateOf`, the late label and the hint): a `.slack.before` and a `.slack.after` group per side with positive slack (`slackLines`), each with a `.slack-line`, a `.slack-tick` at its far end and a `.slack-label` (`2d`, removed when it does not fit the line) and the hover text `Content has 1d slack before and 2d slack after.`; a line starts at the outer end of the gap bars on its side (else the bar's edge) and is as long as the slack covers in available time from that edge (`shiftInAvailableTime`), so line and label come from the same `slackOf` estimate; each group follows the shown offset of its side (`updateSlack`: start for before, end for after), like the gap bars; the class `critical` on the wrapper when `after` ≤ 0 (outline colour `--g-critical-color`); a `.late` group when the bar ends after the earlier of the window's latest end and the own limit it misses (`lateOf`), with a `.late-shade` from there to the bar's end, a `.late-label` inside it (`1d late`, `visibility: hidden` when it does not fit, shown again once a drag widens the shade enough) and a `.late-limit` line at that instant reaching above the bar with a `.late-limit-label` naming the cause by entry names (`by 1d after end of Draft` for an own limit via `describeLimit`, `for Review` for another entry's edge); and an `.overdue-effort` group from the end of the done part to now within the bar (`.overdue-effort-shade`, a label `2d overdue` shown only where it fits and clears the name, hover text `<name> has 2d of remaining effort before now: record progress or move it later.`). Hovering the late mark (`input/`) draws a dashed `.cause-link` from the limit line to the edge that sets it and marks that bar `cause` (`--g-cause-color`). Each mark has a one-sentence hover text. Colours `--g-slack-line-color`, `--g-critical-color`, `--g-late-color`, `--g-overdue-effort-color`. While dragging, the limit line stays and the late shade follows the bar's end; the overdue-effort shade follows the shown bar, not the preview (`overdueSpan` starts from the shown progress end and ends at the shown bar's end; `shownOverdueEffort` gives its label and hover text, and hides it when the shown bar has none, from `overdueEffortOf` at now shifted against the shown offset; every task with a done part has the group). Gap bars (`gaps.js` holds `gapBars`, the pure geometry, and the hover texts `limitHint` / `gapHint`; `outerAnchors` in core lists the anchors of the first start and last end): a `.gap-bars` group per task or milestone, with a `.gap-bar-group` per gap (`.gap-bar` rect, `.gap-label` such as `1d` removed when it does not fit, and a `<title>` `Content starts at least 1d after end of Design. Drag its end to change the gap.`). An `after` anchor in the first start's `earliest` is drawn over `[start - gap, start]`, a `before` anchor in the last end's `latest` over `[end, end + gap]` (a gap in a TimeSet over the calendar span it covers); none for zero gaps, groups or other anchors. The rect is `GAP_BAR_WAIST` px shorter than the bar on each side and `--g-gap-opacity` faint; each group follows the shown offset of its edge (`updateGapBars`), so drags and glides move it with the bar. Each gap bar has a `.handle.gap` (in `.gap-handles` in the handle group, unless `readonly` or `readonly_dates`) just outside the drawn shape on its side, with `data-side`, `data-list` and `data-ref` (`<id>.<start|end>`) naming the anchor; it follows the gap bar's offset. Resize handles lie just inside the bar's edges, so the two never overlap. Windows are not drawn yet.

#### Motion and shown offsets

`Bar#showOffset({ start, end, progress })` draws the bar's edges the given px from their rest edges: the shown edges are the rest edges plus the offsets, and arrows, labels, the late shade and the overdue-effort shade follow them; `shownOffset` reads them, `clearOffset` returns to rest. `Bars#setDragOffset(id, offsets)` is the same by id; `hold(id)` freezes a moving bar where it is shown, `drop(id)` clears it, `settle(id, shown)` springs it from `shown` to rest. Bars the preview moves (dependents, groups, milestones) glide from where they were shown to their new rest edges (`_shownEdges`, captured before `refresh` because the change event redraws before `endPreview`).

`Motion` (`motion.js`) is the animation loop: a damped spring per edge offset (`start`, `end`, `progress`) of each bar (`springStep`, sub-steps of at most 16 ms, a frame capped at 100 ms; `springSettled` ends it) driven by `requestAnimationFrame`, running only while some offset springs. A full `render()` cancels all motion. `dragFeel(options, reducedMotion)` maps the options to the drag feel: `prefers-reduced-motion: reduce` means `drag_snap: 'step'`, and `drag_snap: 'step'` means `glide: false`. Input decides when to settle; render runs the motion. `Chart#dragFeel()` reads the media query on each call: input reads it once at drag start, `Bars` once per `showPreview` or `endPreview`.

#### Arrows, Popup

`Arrows` draws one arrow per `core.anchorPairs()` pair. `Popup` shows entry details; the `popup` option and its action callbacks receive the `Chart`.

### Input: `src/input/`

`bindInput(chart, emit)` binds once per chart, by delegation on the container and SVG, so re-rendered elements need no rebinding. Host events (`click`, `double_click`, `hover`) leave through `emit`.

- `drag.js`: `Drag` holds the drag state (by entry id, so it survives a re-render) and turns presses on bars and handles into edits: `dragEdit(type, entry, position)` (`move` / `resize` / `progress`, null for what the kind does not allow), stepping for moves and resizes: `dragSteps` keeps the `accepted` step (position, edit, preview) and the `target` (the pointer's snapped position); `stepToward` checks one `core.step` after another with `core.preview` until the target, a refused step (a refusal, a rejection or a resize at its minimum length; kept as `refusal` until `aim` gives a new target) or the frame's `STEP_BUDGET_MS` after at least one check; a `requestAnimationFrame` loop goes on while steps are left, a move in an idle frame checks at once; `bars.showPreview` draws the accepted preview and the refusal's cause. Progress drags preview the pointer's position unchecked. A press on a `.handle.gap` starts a gap drag: it steps the edge the anchor limits with `core.step(instant, direction, anchorKey)`, each step's edit is `{ type: 'gap', …anchorKey, gap: core.gapAt(anchorKey, position) }`, and the bar is shown with the offset of a move while the accepted preview puts the edge where the step asked (`edgeLanded`), else where the preview draws it; a gap below zero is rejected, so the drag stops at gap zero with the cause line. Presses and clicks on `HOVER_ONLY` marks (`.slack`, `.gap-bar-group`) start nothing; they only carry hover text. On release the steps left are checked at once and the accepted edit is requested (none at the start), then `bars.endPreview`. A press released within `DRAG_THRESHOLD_PX` is a click (`isClick`); a double click on a bar dropped less than a second ago opens nothing.
- `feel.js`: pure drag feel. `magnetic(x, snapX, stepPx)` maps the pointer's x to the shown x: sticky at a snap point, free half a step away (a blend of the sine map and the sine map applied twice, weighted by `MAGNETIC_PULL`; higher pulls tighter); `snapStepPx` is the snap step in px at a point (`Infinity` when nothing snaps); `rubberBand(d)` damps the overshoot `d` past where the drag is stopped (`RUBBER_REACH_PX`, `RUBBER_STIFFNESS`). Previews and the released edit still use the nearest snap point.
- `drag.js` feel: with `drag_snap: 'magnetic'` the bar is shown at `magnetic(...)` of the pointer, with `'step'` at the snapped position. With `drag_rubber` the bar follows the pointer through the rubber band, from the accepted position, while a refusal stands or a progress drag is past the bar's ends; when the Planner merely adjusts a position the bar follows the pointer. Progress is magnetic in available time (gaps excluded). On release the bar settles from where it is shown; grabbing a bar mid-motion holds it at its shown edges. A drag tracks the pointer on `document`, with positions from `clientX` plus `scrollLeft`.
- `autoscroll.js`: `AutoScroll` scrolls the container each animation frame while the pointer is within `autoScrollSpeed`'s zone (40 px from the container's left or right side, up to 20 px per frame, any drag type) and keeps the maximum speed past that side; it stops when `scrollLeft` stops changing, and each step re-runs the drag's move so the preview follows a still pointer.
- `pointer.js`: `Pointer` handles bar hovers (host `hover`, the delayed popup with `popup_on: 'hover'`, the date highlight), clicks (popup with `popup_on: 'click'`, host `click`, `double_click` also on a double tap), late-mark hovers (cause link, not while dragging), grid clicks (unselect) and highlight-shade hovers (label).
- `scroll.js`: `bindScroll` calls the chart's scroll upkeep and the adjust button's scroll.

### Facade: `src/gantt.js`

`Gantt(wrapper, stateSpec, options)` creates the Core and the Chart, parses specs, and keeps options and view modes. Coordinates; does not implement.

- State: `setState(stateSpec)` (replace everything, returns `{ problems }`), `getState()` (`StateSpec`), `request(edit)` (the Planner's edit shapes, but a `gap` edit takes `gap` as a duration (`'2d'`) and `ref` as `'<id>.<start|end>'`, and `add` and `update` carry an `EntrySpec`, a partial `update` is merged onto the current entry, and the edit's own fields `from` (the new start of a `move` / `resize`) and `end` may be spec values (times), as `progress` is a number; returns `{ granted, ... }`).
- Chart: `updateOptions`, `changeViewMode`, `scrollToDate`, `scrollToNow`.
- Events (`on`, `off`): `change` (`{ changed, problems }`), `reject` (`{ edit, rejection }`), `click`, `double_click`, `hover`, `view_change`.
- Functional configuration: options (including `now`: an Instant or a time string in the State's time zone, passed to `core.setNow` before the first load and by `updateOptions` (`undefined` keeps now); `null` is the clock; an unparseable value is the problem `invalid-option` and the clock is used; `highlights`, `[{ timeSet, color, label? }]` with ids from the State's `timeSets`; and `move_writes`, `'placement' | 'gap'`, passed to `core.setMoveWrites`), view mode, language, date format; view-mode select and today button (`renderControls`).

## Data flow

**Load:** spec → `parseState` (validates; invalid entries skipped with a problem) → `Core.load({ timeZone, timeSets, availability, entries })` (trusts them) → `schedule` → core `change` → the facade holds it (no `chart.refresh` while rebuilding) → `changeViewMode()` renders the chart → the facade emits `change`.

**Edit / drag:** `Drag` (`input/`) steps with `core.preview` → on drop `core.request` of the accepted edit → Planner grants or rejects → granted: `schedule` → `change` (`changed` ids) → facade `chart.refresh(changed)` then emits `change`, or after `add` / `remove` / `update` a full render, then `change`; rejected: `reject` event; the previewed bars return to the State.

**Render:** Chart `setup()` (Viewport, Grid, Bars, Arrows) → `render()`: background → bars → arrows → initial buffer → `grid.renderRange` → now line.

**View mode change:** facade updates `config.view_mode`, step and core snap → `configureChart()` (Viewport scale and anchor, Grid step and formats) → full re-render.

**Scroll:** `input/` rAF-throttles `chart.updateBuffer` → `viewport.needsBufferUpdate` → `viewport.updateBufferRange` → Grid removes elements outside the new range, renders the left/right deltas, clamped to date limits.

## Utilities

- `src/time/time_set.js`: `TimeSet`, an immutable lazy tree of weekly patterns, interval lists and union / intersection / difference nodes (`contains`, `intervals(from, to)`, `measure(from, to)`, `take(start, amount, limit)`, `takeBefore(end, amount, limit)`, its mirror filling backwards). `TimeSet.always` and `TimeSet.never` are the identities. Nothing is materialized; queries walk the tree for the requested range.
- `src/time/temporal_utils.js`: parsing with fallbacks, durations in short format (`1d`, `2h`, `30min`, compound `1d 2h`) or ISO 8601, arithmetic (`addDuration`, `durationBetween`, `floor`), relative offsets, multi-language formatting, `formatEffort` and `formatTime` (efforts, offsets and instants as specs write them). Re-exports `Temporal` from `temporal-polyfill`.
- `src/render/svg_utils.js`: SVG element creation, DOM helpers (`$`), animation.
- `src/render/view_modes.js`: view modes (Hour, Quarter Day, Half Day, Day, Week, Month, Year) and default options.

## Styling

`src/styles/`: `gantt.css` (layout and element styles, native CSS nesting) imports `theme.css` (color tokens as `--g-*` custom properties on `:root`). Each themed token is a `light-dark()` pair, resolved by the chart's `color-scheme`: inherited from the page, or forced with a `dark` / `light` class on the wrapper element.

## Build

Vite library build from `src/index.js` (exports `Gantt`, `Core` and the spec functions) → `dist/tempogatchi.es.js`, `dist/tempogatchi.umd.js`, `dist/tempogatchi.css`. ESLint and Prettier on `src/` and `test/`. Vitest unit tests in `test/`; renderer and input tests in `test/render/*.dom.test.js` and `test/input/*.dom.test.js` run in happy-dom (`// @vitest-environment happy-dom`, helpers in `test/render/dom.js` stub the layout calls it lacks, such as `getBBox`). GitHub Actions (`.github/workflows/ci.yml`) runs lint, format check, tests and build on pushes to `master` and on pull requests.
