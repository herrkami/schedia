# Step 1: split into spec layer, core and renderer

Status: design, 2026-12-04. First of four steps in the open proposal *entries with planned/scheduled slots, time sets and contexts* ([decisions.md](../decisions.md)). Read that proposal first; this document only covers step 1.

## Terms

| Term | Meaning |
| --- | --- |
| **State** | Everything the core knows: entries and state-wide settings (`timeZone`). Later also contexts and named time sets. Temporal values only. |
| **Entry** | One row of the chart, `kind: task \| group \| milestone`. Consists of planned and scheduled slots. |
| **PlannedSlot** | Work the user wants placed: `effort`, `from`, `until`. Written only by the Planner. |
| **ScheduledSlot** | A placed piece of work: `start`, `end`, pointing to its PlannedSlot. Written only by the Scheduler. |
| **Spec** | The readable, JSON-safe form: `StateSpec`, `EntrySpec`. Strings such as `'2d'`, `'2026-03-06'`, `'A.end'`. What users write and export produces. |
| **Planner** | The only writer of `planned` and `progress`. Grants or rejects edit requests. |
| **Scheduler** | The only writer of `scheduled`. Computes it from `planned`. |
| **calendar** | Temporal's calendar system (ISO). Never used for availability. |

Terms from the Frappe code (`Task`, `start`/`end`/`duration`/`dependencies` as input keys, `toSpec`, `_original`, `_index`) do not appear in the core, the spec layer or the renderer after step 1.

## Intent

The task data, the scheduling logic and the rendering are tangled: every component reaches every other through `gantt`, `Task.start`/`end` are written by Bars, Scheduler and the public API alike, and pixel math decides dependency moves. Steps 2–4 (time sets, constraint propagation, contexts with capacity) each need a clean place to live and stable interfaces to build against.

Step 1 crystallizes those interfaces now, with a deliberately trivial scheduler, so later steps change behaviour inside components, not the interfaces between them.

## Goals

- Four parts with one-directional dependencies: **spec layer** → **core** (State, Planner, Scheduler) ← **renderer**, connected by the **Gantt facade**.
- The core imports nothing from the renderer or the DOM and is unit-tested without a DOM.
- `planned` is written only by the Planner, `scheduled` only by the Scheduler. The renderer reads `scheduled` and sends edit requests.
- Internals are Temporal only; readable values are converted in the spec layer.
- The spec mirrors the state; no Frappe input format.
- The demo keeps working after every migration step.

## Non-goals

- Time sets, availability, contexts, capacity, placement, more than one slot per entry in practice (steps 2 and 4). The lists exist; step 1 fills one PlannedSlot and one ScheduledSlot per entry.
- Backward propagation, slack, critical path, policies (step 3).
- `kind: group` and `kind: milestone` behaviour. The field exists; only `task` is accepted.
- Replacing `ignore` / `holidays` / `is_weekend`. They stay in the renderer unchanged and are replaced in step 2.
- **The public API.** Designed as its own project after step 1 ([issues.md](../issues.md)). Step 1 has a provisional facade (below).
- Snapping to other entries' start or end.
- A Frappe input adapter. Possible later as a separate module.
- The 20 000 px scroll limit; renaming the package away from `frappe-gantt` ([issues.md](../issues.md)).

## Anti-goals

- The renderer writing `planned` or `scheduled` directly, or computing dependency effects itself.
- Strings, `Date` or pixel values inside the core.
- A second path that mutates entries outside the Planner.
- Frappe names or shapes leaking into the core, the spec or the renderer's interface to the core.

## Constraints

- Backward compatibility is not required.
- Existing decisions stay: Temporal via `temporal-polyfill` only; Viewport is the coordinate authority; fixed-width SVG with native scrolling; buffered grid elements; grid step ≠ snap.

## Approaches

1. **Headless core + renderer + thin facade** *(chosen)*. Core usable and testable without a DOM; renderer depends only on the core's interface. Most rework, done incrementally.
2. Reorganize under `Gantt` as it is: same modules, still reaching each other through `gantt.*`. Faster, but nothing enforces the boundaries, which defeats the purpose.
3. Rewrite beside the old code: clean, but breaks the demo for long and rewrites renderer parts already fixed.

## Structure

```
src/
  index.js            exports Gantt (facade) and the core for headless use
  gantt.js            provisional facade: options, connects core and renderer
  time/               Temporal helpers (today's temporal_utils.js), zone passed in
  spec/               StateSpec ⇄ State, EntrySpec ⇄ Entry
  core/
    state.js          State: entries, timeZone, reference index
    planner.js        Planner: edit requests → planned, snap
    scheduler.js      Scheduler: planned → scheduled
    events.js         small emitter used by the core
  render/
    chart.js, viewport.js, grid.js, bars.js, bar.js, arrows.js, arrow.js, popup.js, svg_utils.js, view modes
  styles/
```

Dependency rule: `core/` imports only `time/`. `spec/` imports `time/` and `core/` types. `render/` imports `time/` and uses the core only through the interface below. Only `gantt.js` and `index.js` import all of them.

## State (internal, Temporal only)

```js
State {
  timeZone: string,                   // default 'UTC'
  entries: [Entry],                   // order = display order
}

Entry {
  id: string,
  name: string,
  kind: 'task',                       // 'group' | 'milestone' later
  planned: [PlannedSlot],             // Planner only
  scheduled: [ScheduledSlot],         // Scheduler only
  progress: number,                   // 0–100, recorded fact; Planner only
  display: object,                    // opaque to the core, see "Frappe leftovers"
}

PlannedSlot {
  id: string,                         // `${entry.id}#${index}`
  effort: Temporal.Duration,
  from: [Bound],                      // not before any of these
  until: [Bound],                     // not after any of these (deadlines)
}

Bound = Temporal.Instant | { ref: string, at: 'start' | 'end' }   // ref = entry id

ScheduledSlot { planned: string, start: Temporal.Instant, end: Temporal.Instant }  // planned = PlannedSlot.id
```

- An entry's `start` / `end`, as used by references: the start of its first and the end of its last ScheduledSlot.
- Dependencies are not stored separately. The State keeps a derived index (entry → entries referencing it) for the Scheduler's ordering and for arrows.
- `effort` is a calendar length in step 1 (no availability), so `end = start + effort`.
- `state.timeZone` is used by the spec layer (local dates and times), the Planner (snap) and the renderer (labels). The hard-coded `DEFAULT_TIMEZONE` in `temporal_utils.js` goes; helpers take the zone as a parameter.

## Spec layer (`spec/`)

`parseState(StateSpec) → { state, problems }`, `formatState(State) → StateSpec`, and the same per entry (`parseEntry`, `formatEntry`). All readable forms are handled here and nowhere else.

```js
StateSpec { timeZone?: 'UTC', entries: [EntrySpec] }

EntrySpec {
  id: 'B',                            // required: references need it
  name: 'Review',
  kind?: 'task',
  planned?: [PlannedSlotSpec],
  progress?: 40,
  display?: { … },
}

PlannedSlotSpec {
  effort: '5d',                       // short form ('2h', '1d 2h') or ISO 8601
  from?: ['2026-03-05', 'A.end'],     // one value or a list
  until?: '2026-03-20',
}
```

- **Shorthand**: an EntrySpec without `planned` may put `effort` / `from` / `until` at the top level; this is one PlannedSlot. `formatEntry` writes the shorthand when an entry has exactly one slot.
- **Time values**: ISO date, date-time, or zoned date-time strings, interpreted in `state.timeZone` when they carry no zone; Temporal objects are accepted as well. A date-only `from` is the start of that day.
- **`until` is inclusive for dates**: `until: '2026-03-06'` means through March 6 (stored as `03-07T00:00`). The rule and its known gap (an explicit midnight time is treated the same) move here from `tasks.js`. `formatEntry` reverses it.
- **References**: `'A.start'`, `'A.end'`, parsed to `{ ref, at }`. A bare `'A'` means `'A.end'`.
- **Round trip**: a value unchanged since parsing is formatted back as the original string, so parse → format without edits returns the user's spec. The spec layer keeps the original strings next to the state for that; the core never sees them.
- **Problems** (not exceptions): `invalid-spec` (with field and reason), `missing-start` (no `from` at all; required in step 1, references alone come with step 3), `unknown-ref` at load.

## Scheduler (`core/scheduler.js`)

`schedule(state) → { changed: Set<id>, problems: [Problem] }`. Recomputes `scheduled` for all entries; writes nothing else.

Step 1 algorithm (forward only):

1. Order entries topologically over references; bounds referencing unknown ids are skipped (`unknown-ref`). Entries in a cycle get a `cycle` problem naming the ids and are scheduled from their fixed bounds only.
2. `start` = the latest of all `from` bounds (fixed instants and referenced `start` / `end` of entries already scheduled).
3. `end = start + effort`; one ScheduledSlot.
4. `end` later than an `until` bound: `late` problem with the bound and the amount.

The Scheduler always recomputes from `planned` and never writes back into it. A dependent pushed later by its predecessor therefore moves back when the predecessor moves earlier again, down to its own fixed `from` and no further.

## Planner (`core/planner.js`)

The only writer of `planned` and `progress`. Every change is a request:

```js
planner.request(edit) → { granted: true, changed: Set<id> } | { granted: false, rejection: Rejection }

edit =
  | { type: 'move',     id, from: Instant }                      // bar dragged
  | { type: 'resize',   id, from?: Instant, effort?: Duration }  // left handle: from + effort; right: effort
  | { type: 'progress', id, progress: number }
  | { type: 'add', entry: Entry } | { type: 'remove', id } | { type: 'update', id, entry: Entry }

planner.load(entries) → { problems }     // bulk path: initial load and replacing all entries
planner.snap(instant) → Instant
```

- On a grant the Planner applies the edit, runs the Scheduler and emits `change`. On a rejection it emits `reject`.
- `load` never rejects: invalid entries are skipped with a problem; cycles and unknown references are reported by the Scheduler.
- The core never sees specs: `add`, `update` and `load` take parsed entries. The facade parses with the spec layer first; for a partial update it merges the partial EntrySpec onto `formatEntry(entry)` and parses the result. `update` replaces the entry; its `id` cannot change. `remove` also drops references to the removed entry from other entries and lists those in `changed`.
- A `move` or `resize` rewrites the slot's *fixed* `from` bound; references stay.

Rejections `{ code, message, ids }`:

| Code | When |
| --- | --- |
| `before-reference` | `move` / `resize` only: the requested start is before a referenced bound (B before A's end). `add`, `update` and `load` are not rejected for this; the Scheduler pushes the entry later. |
| `non-positive-effort` | `effort ≤ 0` |
| `cycle` | `add` / `update` would create a reference cycle |
| `unknown-entry`, `unknown-ref`, `duplicate-entry` | as named |

The Planner knows no rendering options. Rejection options (e.g. "a drag dissolves the reference") are deferred.

### Snap

Snapping is the granularity of user edits, so it belongs to the Planner. `planner.snap(instant)` rounds to the nearest boundary of the snap duration, aligned to the calendar in `state.timeZone` (whole hours, days, …), not to the viewport. The Planner snaps every `move` / `resize`; the renderer calls the same function for the drag preview only.

The snap duration is a Planner setting. In step 1 the facade sets it from the view mode (`snap_at`, or the view mode's step for `'unit'`) whenever the view mode changes. How multi-day durations (`7d`, `30d`) align is the builder's call; ISO weeks and calendar months are the natural choice.

`Scheduler.getSnapPosition(dx)` is removed. In decisions.md, "grid step ≠ snap" stays; "snap belongs to Scheduler" becomes "snap belongs to the Planner".

## Core interface used by the renderer

```js
core.state                   // read-only by convention: entries, timeZone
core.dependencies()          // [{ from: id, to: id }] derived from references, for arrows
core.extent()                // { start, end } over all ScheduledSlots
core.request(edit)           // Planner
core.snap(instant)           // Planner
core.on('change', ({ changed, problems }) => …)
core.on('reject', ({ edit, rejection }) => …)
```

The core hands out live objects in step 1; the renderer must not write them.

## Renderer (`render/`)

- `Bar` draws an entry's `scheduled` list (one rect per ScheduledSlot; one in step 1). Positions from `start` / `end` via Viewport. Progress width from `progress`. Expected progress uses the scheduled start and end.
- `Bars` drag: only the dragged bar previews (positions snapped with `core.snap`); dependents do not move during the drag. On drop: one `move` or `resize` request. On `change`: refresh the bars in `changed` and their arrows. On `reject`: refresh the dragged bar from `scheduled` (it snaps back). The dependency check in `Bar.updateBarPosition` is removed.
- Progress drag sends a `progress` request.
- `Arrows` take their edges from `core.dependencies()`.
- Chart uses `core.extent()` where it now uses `gantt.tasks.getExtent()` (anchor date, relative `bounds`, `scroll_to`).
- Row index = position in `core.state.entries` (replaces `Task._index`).
- Renderer components receive the core and their options through their constructors; they do not hold the facade and never reach `gantt.tasks` or `gantt.scheduler`.
- `ignore`, `holidays`, `is_weekend` stay as they are and keep reading their options. Dead `config.ignored_positions` is removed.

## Facade (`gantt.js`), provisional

Creates the core and the renderer, owns options and the view-mode controls, sets the Planner's snap duration on view-mode changes, and forwards core events to the host. Its API is only what the demo needs and uses the new terms (entries, specs, `change` / `reject`); no Frappe names. The real public API is designed after step 1.

## Frappe leftovers kept as they are

Flagged here, revisited with the public API, not designed now:

- `display`: `color`, `color_progress`, `custom_class`, `thumbnail`, `invalid`. Carried through the spec layer and the state unchanged; only the renderer reads them.
- Options `readonly`, `readonly_dates`, `readonly_progress`: renderer options that disable handles and drags, not API edits.
- `popup`, `popup_on`, `bounds`, view modes and the other display options.

## Testing

- `spec/`: values (durations, dates, zoned values, references, inclusive `until`), shorthand vs `planned`, round trip without edits returns the input, format after a move and a resize writes the new values, problems.
- `core/scheduler`: chains, several references, push later and move back no further than the own `from`, `cycle`, `unknown-ref`, `late`.
- `core/planner`: each rejection code; a grant runs the Scheduler and reports `changed`; `remove` drops references; `update` merges; `load` reports instead of rejecting; snap at hour, day and multi-day durations in a non-UTC zone.
- Today's `tasks.test.js` cases are rewritten for the new spec; `temporal_utils.test.js` follows the zone parameter.
- Renderer: no DOM tests yet; drag, resize, progress, reject snap-back and arrows are checked by hand in the demo.

## Migration order

Each step leaves the demo working.

1. `time/` with zone parameters; `spec/` and `core/state.js`; convert the demo's task lists to the new spec; the renderer reads entries (`task.start` → `scheduled[0].start`, …).
2. Scheduler with references; arrows from `core.dependencies()`.
3. Planner, requests and snap; Bars send requests; remove direct mutation and `getSnapPosition`.
4. Move renderer files to `render/`; cut renderer access to `gantt.tasks` / `gantt.scheduler`; provisional facade in `gantt.js`.
5. Update architecture.md, decisions.md (snap owner, step 1 done), README.

## Left to the builder

- Names of internal helpers, the file split inside `render/`, and how the core object is assembled (one class, or State + Planner + Scheduler wired together).
- How `changed` refreshes are batched in the renderer.
- Alignment of multi-day snap durations.
- The demo's adjustments.
