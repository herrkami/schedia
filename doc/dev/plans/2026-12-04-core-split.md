# Core Split Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split the Frappe-derived code into a spec layer, a headless core (State, Planner, Scheduler) and a renderer, connected by a provisional facade, with planned/scheduled slots as the interfaces.

**Architecture:** New code is built bottom-up and unit-tested without a DOM (`time/` → `core/state` → `spec/` → `core/scheduler`, `core/snap`, `core/planner` → `core/core`). Then the renderer and facade switch onto the core in one cut, after which the renderer is moved to `render/`, decoupled from the facade, and given the State's time zone.

**Tech Stack:** Vanilla ES modules, Temporal via `temporal-polyfill` (only through `src/time/temporal_utils.js`), Vitest, Vite, pnpm.

**Spec:** [doc/dev/specs/2026-12-04-core-split-design.md](../specs/2026-12-04-core-split-design.md). Read its Terms table first.

## Global Constraints

- Branch `core-split`. Commit format `<type>: <subject>`, lowercase, imperative; end every commit message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- `src/core/` imports only `src/time/`. `src/spec/` imports `src/time/` and `src/core/`. `src/render/` imports `src/time/` and `src/core/` (functions like `scheduledStart`), never `src/spec/` or the facade. Only `src/gantt.js` and `src/index.js` import everything.
- No strings, `Date` or pixel values inside `src/core/`; only `Temporal.Instant` / `Temporal.Duration` and plain data.
- No Frappe names in `src/core/`, `src/spec/` or the renderer's interface to the core: no `Task`, `uid`, `toSpec`, `_original`, `_index`, `start`/`end`/`duration`/`dependencies` as spec keys.
- `planned` and `progress` are written only by `src/core/planner.js`; `scheduled` only by `src/core/scheduler.js`.
- Problems and rejections are plain objects `{ code, message, ids }`, never thrown.
- Code style (CLAUDE.md): names carry meaning; comments only for non-obvious facts.
- Every task ends with `pnpm test`, `pnpm lint` and `pnpm prettier-check` passing. After task 8, also `pnpm build`, and check the demo at <http://localhost:5173> (`pnpm host`, usually running; run `pnpm build` for CSS).

## Review Focus

1. **Entry ids with spaces, dots or quotes** (`'Task 0'`, `'v1.2'`). References must parse (`'v1.2.end'`) and the renderer must not break selectors. Tests: Task 3 (`parseBound`), Task 8 step (selectors use `CSS.escape`).
2. **A non-UTC State across a DST change.** `'1d'` effort over the Europe/Berlin spring change is 23 h, and snapping to days must land on local midnight. Tests: Task 1 and Task 6.
3. **Empty state** (no entries). `extent()` is `null`, the scheduler reports nothing, and the chart still renders. Tests: Task 2, Task 5; manual check in Task 8.
4. **A rejected drag.** The bar snaps back and no entry changes. Test: Task 7 (state unchanged after rejection).
5. **Removing a referenced entry.** Dependents lose the reference and are rescheduled from their own `from`. Test: Task 7.

---

### Task 1: `time/` with time-zone parameters

**Files:**
- Move: `src/temporal_utils.js` → `src/time/temporal_utils.js` (`git mv`); fix all imports in `src/` and `index.html`
- Move: `test/temporal_utils.test.js` → `test/time/temporal_utils.test.js`
- Modify: `src/time/temporal_utils.js`

**Interfaces:**
- Produces:
  - `toPlainDateTime(instant, timeZone = 'UTC')`, `toInstant(pdt, timeZone = 'UTC')`, `addDuration(instant, duration, timeZone = 'UTC')`, `floor(instant, scale, timeZone = 'UTC')`. Defaults stay until Task 10.
  - `tryParseDuration(str: string) → Temporal.Duration | null`. Same grammar as `parseDuration`, but returns `null` instead of warning. `parseDuration` becomes a wrapper with today's warn-and-1-day fallback.
  - `durationBetween(start: Instant, end: Instant, timeZone: string) → Temporal.Duration`. Uses `ZonedDateTime.since` with `largestUnit: 'day'`, so that `addDuration(start, durationBetween(start, end, tz), tz)` equals `end`.

- [ ] **Step 1: Move the files and fix imports**; run `pnpm test`. Expected: PASS (no behaviour change).
- [ ] **Step 2: Write failing tests** in `test/time/temporal_utils.test.js`:

```js
const berlin = 'Europe/Berlin';
test('addDuration: 1d across the spring DST change is 23h', () => {
    const start = Temporal.Instant.from('2026-03-28T23:00:00Z'); // 03-29 00:00 Berlin
    const end = addDuration(start, Temporal.Duration.from({ days: 1 }), berlin);
    expect(end.toString()).toBe('2026-03-29T22:00:00Z'); // 03-30 00:00 Berlin
});
test('durationBetween round-trips with addDuration', () => {
    const start = Temporal.Instant.from('2026-03-28T23:00:00Z');
    const end = Temporal.Instant.from('2026-03-31T08:00:00Z');
    const d = durationBetween(start, end, berlin);
    expect(addDuration(start, d, berlin).equals(end)).toBe(true);
});
test.each(['3h', '1d 2h', 'PT3H'])('tryParseDuration %s', (s) =>
    expect(tryParseDuration(s)).not.toBeNull());
test.each(['', '3x', 'soon'])('tryParseDuration rejects %j', (s) =>
    expect(tryParseDuration(s)).toBeNull());
```

- [ ] **Step 3: Run** `pnpm vitest run test/time`. Expected: FAIL (functions missing / zone ignored).
- [ ] **Step 4: Implement** the interfaces above.
- [ ] **Step 5: Run** `pnpm test && pnpm lint && pnpm prettier-check`. Expected: PASS.
- [ ] **Step 6: Commit** `refactor: move temporal utils to time/ and add time-zone parameters`.

---

### Task 2: `core/state.js`

**Files:**
- Create: `src/core/state.js`
- Test: `test/core/state.test.js`

**Interfaces:**
- Consumes: Temporal from `../time/temporal_utils`.
- Produces (Entry, PlannedSlot, ScheduledSlot and Bound are plain objects shaped as in the spec's State section):
  - `scheduledStart(entry) → Instant | undefined`, `scheduledEnd(entry) → Instant | undefined`: first slot's `start`, last slot's `end`.
  - `referencesOf(entry) → [{ ref, at }]` over all planned slots' `from` and `until`.
  - `class State`:
    - `constructor({ timeZone = 'UTC' } = {})`; fields `timeZone`, `entries` (array, display order);
    - `entry(id)`, `replaceAll(entries)`, `add(entry)`, `replace(entry)` (same id, same position), `remove(id)`;
    - `dependents(id) → Entry[]` (entries referencing `id`);
    - `order() → { order: Entry[], cyclic: Entry[] }`: Kahn's algorithm over references to known ids. `cyclic` holds everything left over (cycle members and entries behind them), in display order;
    - `dependencies() → [{ from, to }]`, where `from` is the referenced id and `to` the referencing one; unique pairs, known ids only;
    - `extent() → { start, end } | null` over all ScheduledSlots.
  - The reference index is rebuilt by every mutating method; entries are not copied.

- [ ] **Step 1: Write failing tests** with a local helper `entry(id, from = [], scheduled = [])` building a plain Entry with one PlannedSlot (`effort: P1D`):
  - `order()` puts `B` (from `{ref:'A', at:'end'}`) after `A`, whatever the display order; `cyclic` is empty.
  - `A → B → A` puts both in `cyclic`; `C` referencing `B` is in `cyclic` too.
  - A reference to an unknown id is ignored by `order()` and `dependencies()`.
  - `dependencies()` returns `[{ from: 'A', to: 'B' }]` once, even if B references A in `from` and `until`.
  - `dependents('A')` after `remove('B')` is `[]`.
  - `extent()` of an empty State is `null`; with two scheduled entries it spans both.
- [ ] **Step 2: Run** `pnpm vitest run test/core/state.test.js`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `src/core/state.js`.
- [ ] **Step 4: Run** the tests, lint and prettier. Expected: PASS.
- [ ] **Step 5: Commit** `feat: add State with reference index`.

---

### Task 3: `spec/values.js`, readable values

**Files:**
- Create: `src/spec/values.js`
- Test: `test/spec/values.test.js`

**Interfaces:**
- Consumes: `tryParseDuration`, `toPlainDateTime`, `toInstant`, Temporal from `../time/temporal_utils`.
- Produces:
  - `parseTime(value, timeZone) → Instant | null`. Accepts `Temporal.Instant`, `ZonedDateTime`, `PlainDateTime`, `PlainDate` and strings. Strings are tried in this order: `Instant.from`, `ZonedDateTime.from`, `PlainDateTime.from` (covers date-only and `'2026-03-05 10:00'`), each read in `timeZone`. Anything else gives `null` (no `Date`, no numbers).
  - `parseUntil(value, timeZone) → Instant | null`. Like `parseTime`, plus one day if the local time is midnight. This is the inclusive rule, including its known gap.
  - `parseBound(value, timeZone, side: 'from' | 'until') → Bound | null`. A time value first (with `parseUntil` for `'until'`); otherwise a reference: `'<id>.start'`, `'<id>.end'`, or bare `'<id>'` meaning `.end`. The suffix is split at the last `.` only if it is `start` or `end`. An empty string gives `null`.
  - `formatTime(instant, timeZone) → string`: `PlainDate` string at local midnight, else `PlainDateTime` string (`smallestUnit: 'minute'` if seconds are zero).
  - `formatUntil(instant, timeZone)`: the reverse of `parseUntil`. At local midnight it writes the previous date.
  - `formatBound(bound, timeZone, side)`: `'<id>.start'` / `'<id>.end'` for references.
  - `formatEffort(duration) → string`: each non-zero field unbalanced, in the order `y mo w d h min s ms`, joined by spaces (`P1DT2H` → `'1d 2h'`).

- [ ] **Step 1: Write failing tests** (`tz = 'Europe/Berlin'` unless noted):

```js
expect(parseTime('2026-03-05', 'UTC').toString()).toBe('2026-03-05T00:00:00Z');
expect(parseTime('2026-03-05', tz).toString()).toBe('2026-03-04T23:00:00Z');
expect(parseTime('2026-03-05 10:00', 'UTC').toString()).toBe('2026-03-05T10:00:00Z');
expect(parseTime('2026-03-05T10:00:00+09:00', tz).toString()).toBe('2026-03-05T01:00:00Z');
expect(parseTime(new Date(), 'UTC')).toBeNull();
expect(parseUntil('2026-03-06', 'UTC').toString()).toBe('2026-03-07T00:00:00Z');
expect(parseUntil('2026-03-06 18:00', 'UTC').toString()).toBe('2026-03-06T18:00:00Z');
expect(parseBound('A.start', 'UTC', 'from')).toEqual({ ref: 'A', at: 'start' });
expect(parseBound('Task 0', 'UTC', 'from')).toEqual({ ref: 'Task 0', at: 'end' });
expect(parseBound('v1.2.end', 'UTC', 'from')).toEqual({ ref: 'v1.2', at: 'end' });
expect(parseBound('v1.2', 'UTC', 'from')).toEqual({ ref: 'v1.2', at: 'end' });
expect(formatUntil(parseUntil('2026-03-06', tz), tz)).toBe('2026-03-06');
expect(formatTime(parseTime('2026-03-05 10:30', tz), tz)).toBe('2026-03-05T10:30');
expect(formatEffort(Temporal.Duration.from('P1DT2H'))).toBe('1d 2h');
```

- [ ] **Step 2: Run** `pnpm vitest run test/spec/values.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** `src/spec/values.js`.
- [ ] **Step 4: Run** tests, lint, prettier. Expected: PASS.
- [ ] **Step 5: Commit** `feat: parse and format readable spec values`.

---

### Task 4: `spec/entry.js` and `spec/state.js`

**Files:**
- Create: `src/spec/entry.js`, `src/spec/state.js`, `src/spec/index.js` (re-exports)
- Test: `test/spec/entry.test.js`, `test/spec/state.test.js`

**Interfaces:**
- Consumes: Task 3 functions; `State` is not needed here.
- Produces:
  - `parseEntry(spec: EntrySpec, timeZone) → { entry } | { problem }`. Problems:
    - `invalid-spec` (message names the field) for: missing or empty `id` (numbers become strings), unknown `kind`, both `planned` and top-level `effort`/`from`/`until`, missing or invalid `effort`, an unparseable bound, `progress` outside 0–100;
    - `missing-start` when a slot has no fixed `from` instant.

    Defaults: `name = id`, `kind = 'task'`, `progress = 0`, `display = {}`. PlannedSlot ids are `` `${id}#${i}` ``, and `scheduled = []`.
  - `formatEntry(entry, timeZone) → EntrySpec`: canonical form via Task 3 (no memory of the input strings). Uses the shorthand for one slot; `from` / `until` are written as a single value when the list has one element. Defaults are omitted.
  - `parseState(spec: StateSpec) → { timeZone, entries, problems }`. Skips invalid entries; a duplicate id gives `invalid-spec` for the later one. `timeZone` defaults to `'UTC'`.
  - `formatState(state: State) → StateSpec`, which writes `timeZone` only if it is not `'UTC'`.

- [ ] **Step 1: Write failing tests:**
  - shorthand `{ id:'B', from:['2026-03-05','A.end'], effort:'5d' }` parses to one slot with `from: [Instant 2026-03-05, {ref:'A',at:'end'}]` and effort `P5D`;
  - the same entry written with `planned: [...]` parses equal;
  - round trip of canonical specs: `formatEntry(parseEntry(x).entry)` deep-equals `x` for `x` = the shorthand above, one with `until: '2026-03-20'`, and one with `planned` of two slots; a non-canonical input `effort: 'PT120H'` formats as `'120h'` (fields are not balanced);
  - after setting `entry.planned[0].from[0]` to a new Instant, `formatEntry` writes the new date and keeps `'A.end'`;
  - after changing the effort to `P2DT3H`, `formatEntry` writes `'2d 3h'`;
  - problems: no `id`; `effort: 'soon'`; only `from: 'A.end'` → `missing-start`; `kind: 'group'` → `invalid-spec`;
  - `parseState({ entries: [a, a] })` gives one entry and one `invalid-spec`; `formatState` of a parsed State spec round-trips.

  Carry over every case in today's `test/tasks.test.js` that still has a meaning in the new spec: effort forms (`'6d'`, `'PT3H'`, `'1d 2h'`, `'1m'`) and the inclusive `until`.
- [ ] **Step 2: Run** `pnpm vitest run test/spec`. Expected: FAIL.
- [ ] **Step 3: Implement** the three files.
- [ ] **Step 4: Run** tests, lint, prettier. Expected: PASS.
- [ ] **Step 5: Commit** `feat: add spec layer for entries and state`.

---

### Task 5: `core/scheduler.js`

**Files:**
- Create: `src/core/scheduler.js` (the old `src/scheduler.js` stays until Task 8)
- Test: `test/core/scheduler.test.js`

**Interfaces:**
- Consumes: `State`, `scheduledStart`, `scheduledEnd` (Task 2); `addDuration` (Task 1).
- Produces: `schedule(state: State) → { changed: Set<string>, problems: Problem[] }`.
  - Order and start time follow the spec's four steps, using `state.order()` and `addDuration(start, effort, state.timeZone)`.
  - Each PlannedSlot gets one ScheduledSlot `{ planned: slot.id, start, end }`. Slots of one entry are placed independently.
  - `changed` holds the ids whose ScheduledSlots differ (by `start`/`end` equality) from before.
  - Problem codes: `unknown-ref` (ids `[entry, ref]`), `cycle` (ids of all `cyclic` entries, one problem), `late` (ids `[entry]`, message with the amount via `formatDuration`), and `missing-start` (no usable `from`: `scheduled = []`).
  - Cyclic entries use their fixed bounds plus references to entries already scheduled.

- [ ] **Step 1: Write failing tests** (UTC; entries built with a local helper):
  - B (`from: [03-05, A.end]`, `5d`) with A ending 03-07 → B starts 03-07, ends 03-12;
  - A moved to end 03-02 → B starts 03-05 (its own `from`); both cases report B in `changed`;
  - two references → latest wins; `A.start` reference uses A's start;
  - `until` 03-10 with end 03-12 → one `late` problem with ids `['B']`;
  - unknown ref → `unknown-ref`, entry scheduled from its fixed `from`;
  - A ↔ B cycle → one `cycle` problem with both ids; both still scheduled from fixed bounds;
  - second run without changes → `changed` empty;
  - empty State → `{ changed: Set(), problems: [] }`;
  - Europe/Berlin: `from 2026-03-29` (local) + `1d` ends at `2026-03-29T22:00:00Z`.
- [ ] **Step 2: Run** `pnpm vitest run test/core/scheduler.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** tests, lint, prettier. Expected: PASS.
- [ ] **Step 5: Commit** `feat: add forward scheduler over references`.

---

### Task 6: `core/snap.js`

**Files:**
- Create: `src/core/snap.js`
- Test: `test/core/snap.test.js`

**Interfaces:**
- Produces: `snap(instant: Instant, duration: Temporal.Duration, timeZone: string) → Instant`. Rounds half-up (`halfExpand`) to the nearest boundary in local time:
  - one non-zero field among ms, s, min, h, where the value divides the next larger unit: `ZonedDateTime.round({ smallestUnit, roundingIncrement })`;
  - `1d`: round to local midnight;
  - `7d` or `1w`: nearest Monday 00:00;
  - `30d` or `1mo`: nearest first of the month 00:00;
  - `1y`: nearest Jan 1;
  - anything else (e.g. `5h`, `3d`, compound durations): round to the largest unit that divides it among the cases above; for `3d` that is days. This is my call, recorded in Task 11.

  Keep the rules as a small ordered table of `{ matches(duration), round(zdt, duration) }` rather than an `if` chain, so a snap configuration can replace or extend it later.

- [ ] **Step 1: Write failing tests:** UTC `10:20` with `15min` → `10:15`, with `1h` → `10:00`, `10:40` with `1h` → `11:00`; `14:00` with `1d` → next midnight; Thursday with `7d` → following Monday, Tuesday → preceding Monday; 03-20 with `1mo` → 04-01; Europe/Berlin `2026-03-29T13:00` local with `1d` → `2026-03-29T22:00:00Z` (03-30 local midnight); `3d` behaves like `1d`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** tests, lint, prettier. Expected: PASS.
- [ ] **Step 5: Commit** `feat: add calendar-aligned snap`.

---

### Task 7: Planner, events and Core

**Files:**
- Create: `src/core/planner.js`, `src/core/events.js`, `src/core/core.js`, `src/core/index.js` (re-exports `Core`, `State`, `schedule`, `snap`, `scheduledStart`, `scheduledEnd`)
- Test: `test/core/planner.test.js`, `test/core/core.test.js`

**Interfaces:**
- Consumes: Tasks 2, 5, 6; `durationBetween` (Task 1).
- Produces:
  - `class Emitter { on(name, fn); off(name, fn); emit(name, payload) }`.
  - `class Planner`:
    - `constructor(state)`; `snapDuration` (default `P1D`), `setSnap(duration)`, `snap(instant)`;
    - `apply(edit) → { granted: true, changed: Set } | { granted: false, rejection }`. It does not schedule. Edits as in the spec, `add` / `update` carrying parsed `Entry` objects. It snaps `from` on `move` and `resize` itself. `move` / `resize` change `planned[0]`, replacing all fixed instants in its `from` with the one new instant, references kept. `progress` is clamped to 0–100.
    - Rejection codes, checked in this order: `unknown-entry`, `duplicate-entry` (add), `unknown-ref` (add/update, references other than the entry itself to unknown ids), `cycle` (add/update: a tentative `State` copy whose `order().cyclic` is non-empty), `non-positive-effort` (`effort.sign <= 0`), `before-reference` (move/resize: snapped `from` before a referenced entry's scheduled `start`/`end`; ids `[id, ref]`).
    - `remove` drops references to the id from all other entries' `from` / `until` and reports them in `changed`.
  - `class Core`:
    - `constructor({ timeZone = 'UTC' } = {})`; `state`;
    - `load({ timeZone, entries }) → { problems }`: replaces everything, schedules, emits `change` with all ids;
    - `request(edit)`: on a grant runs `schedule`, emits `change({ changed, problems })` with the union of the Planner's and the Scheduler's `changed`, returns `{ granted: true, changed }`; on a rejection emits `reject({ edit, rejection })` and returns it;
    - `snap(instant)`, `setSnap(duration)`, `dependencies()`, `extent()`, `on`, `off`.

- [ ] **Step 1: Write failing tests**, through `Core`, with entries from `parseEntry` (UTC, snap `P1D`):
  - `move` A to 03-04 10:00 → A starts 03-04 (snapped), and B, which references A, is pushed; `changed` has A and B; one `change` event;
  - `move` B to before A's end → `before-reference` with ids `['B','A']`; afterwards `formatState(core.state)` deep-equals what it was before (**Review Focus 4**); one `reject` event, no `change`;
  - `resize` with effort `P0D` → `non-positive-effort`;
  - `move` of `'X'` → `unknown-entry`;
  - `add` with an existing id → `duplicate-entry`; `add` referencing `'Z'` → `unknown-ref`; `update` A to reference B (B references A) → `cycle`;
  - `remove('A')` → B has no references left, starts at its own `from`, `changed` has A and B (**Review Focus 5**);
  - `progress` 150 → stored as 100;
  - `load` with a cycle → `problems` contains `cycle`, no exception.
- [ ] **Step 2: Run** `pnpm vitest run test/core`. Expected: FAIL.
- [ ] **Step 3: Implement** the four files.
- [ ] **Step 4: Run** tests, lint, prettier. Expected: PASS.
- [ ] **Step 5: Commit** `feat: add Planner and Core with edit requests`.

---

### Task 8: Renderer and facade on the core

The cut-over: the demo runs on `Core` afterwards. Files stay where they are; Task 9 moves them.

**Files:**
- Create: `src/gantt.js` (provisional facade, from today's `src/index.js`)
- Modify: `src/index.js` (exports only), `src/chart.js`, `src/bars.js`, `src/bar.js`, `src/arrows.js`, `src/arrow.js`, `src/popup.js`, `src/defaults.js` (default `popup` uses `ctx.entry`; drop `move_dependencies`), `src/grid.js` (row count from `core.state.entries.length`; remove `config.ignored_positions`), `index.html`
- Delete: `src/tasks.js`, `src/scheduler.js`, `test/tasks.test.js`

**Interfaces:**
- Consumes: `Core` (Task 7), `parseState`, `formatState`, `parseEntry`, `formatEntry` (Task 4), `scheduledStart`, `scheduledEnd` (Task 2), `parseDuration`, `durationBetween`, `tryParseDuration` (Task 1).
- Produces:
  - `src/index.js`: `export default Gantt` and named exports `Core`, `parseState`, `formatState`, `parseEntry`, `formatEntry`.
  - Facade API (provisional; nothing else public):
    - `new Gantt(wrapper, stateSpec, options)`;
    - `setState(stateSpec) → { problems }` and `getState() → StateSpec`;
    - `request(edit)`, where `add` / `update` may carry an `entry` EntrySpec, partial for `update`. The facade parses it (merging `update` onto `formatEntry(current)`); a parse problem returns `{ granted: false, rejection: { code: 'invalid-spec', … } }`;
    - `on(name, fn)` / `off(name, fn)` for `change`, `reject`, `click`, `double_click`, `hover`, `view_change`;
    - `updateOptions(options)`, `changeViewMode(mode)`, `scrollToDate(date)`, `scrollToNow()`.

    Load problems are logged with `console.warn` and emitted as `change`. On every view-mode change the facade calls `core.setSnap(…)`: `options.snap_at || view_mode.snap_at || '1d'`, and the view mode's `step` for `'unit'`.

- [ ] **Step 1: Facade and loading.** Move `Gantt` into `src/gantt.js` with the API above, using a `Core` instead of `Tasks` / `Scheduler`. Remove `addTask`, `removeTask`, `updateTask`, `setTasks`, `getTasks`, `getTask`, `loadTaskList`, `getBar` and the `options['on_'+name]` event storage (use an `Emitter`).
- [ ] **Step 2: Read side.**
  - `Bars.render` iterates `core.state.entries` with their index as `row`, and creates one `Bar` per entry.
  - `Bar` uses `entry`, `row`, `entry.display.*`, `scheduledStart` / `scheduledEnd` and `entry.progress`.
  - Every selector or class built from an id uses `CSS.escape(id)` (**Review Focus 1**).
  - `Arrows` builds its edges from `core.dependencies()`, and `Arrow` uses `bar.row`.
  - `Chart` uses `core.extent()` (`null` → today's no-task behaviour) for the anchor, the relative `bounds` and `scroll_to`.
  - The popup and the events `click` / `double_click` / `hover` pass the `entry`.
- [ ] **Step 3: Write side.**
  - `Bars` previews only the dragged bar: the preview x is `viewport.dateToX(core.snap(viewport.xToDate(ox + rawDx)))`, and the width is likewise snapped at the end.
  - On drop, send one request:
    - move: `{ type:'move', id, from }`;
    - left handle: `{ type:'resize', id, from, effort: durationBetween(from, scheduledEnd(entry), tz) }`;
    - right handle: `{ type:'resize', id, effort: durationBetween(scheduledStart(entry), snappedEnd, tz) }`;
    - progress: `{ type:'progress', id, progress }`.
  - On `change`, refresh the bars in `changed` and their arrows. On `reject`, refresh the dragged bar.
  - Remove the dependency check in `Bar.updateBarPosition`, `getAffectedTaskIds`, `getSnapPosition` and `commitDateChange` / `commitProgressChange`.
- [ ] **Step 4: Demo.** Convert every task list in `index.html` to entries:
  - `daysSince(dx)` returns `Temporal.Now.plainDateISO().add({ days: dx }).toString()`;
  - `start` → `from`; `end` → an `effort` in days; `dependencies: 'Task 0'` → `from: [date, 'Task 0']`;
  - drop `important`; add an `id` wherever it's missing;
  - imports from `./src/time/temporal_utils.js`; pass `{ entries: [...] }`.
- [ ] **Step 5: Run** `pnpm test && pnpm lint && pnpm prettier-check && pnpm build`. Expected: PASS. `grep -rn "gantt.tasks\|gantt.scheduler\|_index\|\.uid" src` returns nothing.
- [ ] **Step 6: Check the demo by hand:**
  - every chart renders;
  - dragging Task 0 later pushes its dependents, and dragging it back lets them return to their own `from`;
  - dragging a dependent before its predecessor snaps back;
  - resizing from both handles works;
  - progress drag works;
  - arrows follow;
  - `new Gantt('#x', { entries: [] })` in the console renders an empty chart (**Review Focus 3**).
- [ ] **Step 7: Commit** `refactor: run renderer and facade on the core`. The body lists the removed public API and events.

---

### Task 9: `render/` and decoupling from the facade

**Files:**
- Move (`git mv`) into `src/render/`: `chart.js`, `viewport.js`, `grid.js`, `bars.js`, `bar.js`, `arrows.js`, `arrow.js`, `popup.js`, `svg_utils.js`, and `defaults.js` → `src/render/view_modes.js` (view modes and display defaults).
- Modify: all of them, `src/gantt.js`.

**Interfaces:**
- Produces:
  - `new Chart({ core, options, config, emit })`, where `config` is the facade's view-mode/step/ignore config and `emit(name, payload)` forwards host events.
  - Sub-components get the `chart`: `new Bars(chart)`, `new Bar(chart, entry, row)`, `new Arrows(chart)`, `new Arrow(chart, fromBar, toBar)`, `new Grid(chart)`, `new Popup(chart, …)`.
  - DOM nodes the facade used (`$dateLabelsMajor`, `$extras`, `$controls`, …) live on the `chart`; `renderControls` reads them there.

- [ ] **Step 1:** Move the files and fix imports; run `pnpm test && pnpm build`. Expected: PASS.
- [ ] **Step 2:** Replace every `gantt` reference in `src/render/` as above.
- [ ] **Step 3: Run** `grep -rn "gantt" src/render` and `grep -rn "spec/" src/render src/core`. Expected: no matches. Then `pnpm test && pnpm lint && pnpm prettier-check && pnpm build`: PASS.
- [ ] **Step 4:** Repeat the Task 8 demo check.
- [ ] **Step 5: Commit** `refactor: move renderer to render/ and decouple it from the facade`.

---

### Task 10: The renderer uses the State's time zone

**Files:**
- Modify: `src/time/temporal_utils.js` (remove `DEFAULT_TIMEZONE` and the `'UTC'` defaults; `ensureInstant` / `parseInstant` take `timeZone`), every caller in `src/render/`, `src/gantt.js`, `index.html`, and tests that relied on the defaults.

**Interfaces:**
- Produces: `chart.timeZone` (from `core.state.timeZone`, refreshed on load). The view-mode functions take it as a trailing argument: `major_label(instant, lastInstant, lang, timeZone)`, `thick_line(instant, timeZone)`, and likewise for `is_weekend` and holiday and ignore predicates.

- [ ] **Step 1: Write a failing test** in `test/time/temporal_utils.test.js`: `toPlainDateTime(Temporal.Instant.from('2026-03-04T23:30:00Z'), 'Europe/Berlin').day === 5`, and `floor(…, 'day', 'Europe/Berlin')` gives `2026-03-04T23:00:00Z`. Run it; it should pass already. Then remove the defaults and run `pnpm test`: every call site that omitted the zone now fails or misbehaves. Expected: FAIL in the tests that relied on defaults; fix them by passing `'UTC'`.
- [ ] **Step 2:** Pass `chart.timeZone` at every renderer call site. `grep -rn "DEFAULT_TIMEZONE" src` should be empty.
- [ ] **Step 3: Run** `pnpm test && pnpm lint && pnpm prettier-check && pnpm build`. Expected: PASS.
- [ ] **Step 4: Check by hand:** in the demo, load one chart with `timeZone: 'Europe/Berlin'`. Day labels and bars start at Berlin midnight, and day snapping lands on Berlin midnight (**Review Focus 2**).
- [ ] **Step 5: Commit** `feat: render in the state's time zone`.

---

### Task 11: Documentation

**Files:**
- Modify: `doc/dev/architecture.md`, `doc/dev/decisions.md`, `README.md`

- [ ] **Step 1: architecture.md.** Rewrite Components and Data flow for spec layer / core / render / facade:
  - load: spec → parseState → Core.load → schedule → change → render;
  - drag: preview with `core.snap` → request → Planner → schedule → change/reject → refresh;
  - Utilities point to `src/time/`;
  - remove the `Target` lines that step 1 fulfils.
- [ ] **Step 2: decisions.md.**
  - "Grid step ≠ snap": snap belongs to the Planner and is calendar-aligned in `state.timeZone`; add the multi-day rule from Task 6.
  - "Bar is purely visual; Scheduler mutates tasks" becomes "Planner writes planned, Scheduler writes scheduled".
  - "Temporal predicates in Gantt": status unchanged (step 2).
  - Open proposal: mark step 1 done.
  - Add: the core receives parsed entries only (the facade parses), because the core imports only `time/`.
- [ ] **Step 3: README.md.**
  - "Works today": the spec format (`from` / `effort` / `until`, references `'A.end'`, inclusive `until`), the `change` / `reject` events, dependents that follow later and return to their own `from`.
  - The "Try it" example uses `{ entries: [...] }`.
- [ ] **Step 4: Run** `pnpm prettier-check`. Expected: PASS.
- [ ] **Step 5: Commit** `doc: describe the core split`.
