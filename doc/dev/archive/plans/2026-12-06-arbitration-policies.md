# Arbitration Policies Implementation Plan

> **Superseded** by `doc/dev/specs/2026-12-06-windows-design.md` (range model first); kept for its option analysis.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the scheduler's and planner's arbitrations chart-wide options owned by those units, with now no longer outranking bounds by default, and show overdue effort.

**Architecture:** `scheduler.js` and `planner.js` each define their options (names, values, defaults) and validate them through a generic helper. `Core` stores both sets and passes them on; `Gantt` takes them as `options.scheduler` and `options.planner`. Render gets the overdue-effort mark; its old "overdue" (after the latest end) is renamed "late".

**Tech Stack:** JavaScript (ES modules), Temporal polyfill via `src/time/temporal_utils.js`, Vitest (+ happy-dom for render tests), pnpm.

**Spec:** `doc/dev/specs/2026-12-06-arbitration-policies-design.md`

## Global Constraints

- Layers: `time/` ← `spec/`, `core/`; `core/` ← `render/`; `gantt.js` imports all. `core` never imports `spec` or `render`; `render` never imports `spec`. The demo uses only the public API (`src/index.js`).
- Option names and values verbatim: scheduler `overdueEffort: 'pushToNow' | 'flag'` (default `'flag'`), `chooseLatestEndBy: 'ownUntilAndDependents' | 'ownUntil'` (default `'ownUntilAndDependents'`), `placeWithoutFrom: 'asLateAsPossible' | 'asEarlyAsPossible'` (default `'asLateAsPossible'`); planner `dragUnstartedBeforeNow: 'stopAtNow' | 'allowAndFlag'` (default `'allowAndFlag'`), `dragReferencing: 'addFixedFrom' | 'moveReferencedAlong'` (default `'addFixedFrom'`), `resizeKeeps: 'donePercentage' | 'doneEffort'` (default `'donePercentage'`).
- Option definitions live in the unit they configure. The one shared helper (`src/core/options.js`) is generic and knows no option names.
- Problems are reported, never thrown. New problem codes: `invalid-option` (`ids: []`), `overdue-effort` (`ids: [id]`, message `<id> has <duration> of remaining effort before now`, duration via `formatEffort`).
- Terms (doc/dev/architecture.md): entry, PlannedSlot, ScheduledSlot, bound, reference, offset, earliest start, latest end, latest start, slack, critical, now, done effort, remaining effort, preview, limit; new: **overdue effort** (remaining effort scheduled before now). Forbidden: hook, float, buffer, deadline (as a field name), dependency (for a bound), bare "slot", "today" for now.
- "Overdue" means overdue effort only; ending after the latest end is "late".
- Commits: `<type>: <subject>`, imperative, lowercase, no trailing period, no attribution lines. Never stage `doc/dev/brainstorming_gantt.md`, `doc/dev/data_model.json`, `doc/dev/issues.md`.
- Every task: `pnpm test` and `pnpm lint` pass before committing. New decisions go in `doc/dev/decisions.md` with reasons and rejected alternatives.

## Review Focus

1. Changing `scheduler`/`planner` options via `updateOptions` after load: the chart reschedules and redraws without a reload (Task 5).
2. A started task (progress > 0) under `overdueEffort: 'flag'` whose done part ends after now has no overdue effort and no problem (Task 1).
3. `moveReferencedAlong` on an entry with no references behaves exactly like `addFixedFrom` (Task 4).
4. `resizeKeeps: 'doneEffort'` on a task with progress 0 leaves progress 0 (Task 3).
5. A partial options object (`{ scheduler: { overdueEffort: 'pushToNow' } }`) keeps the defaults of the other options (Task 1, Task 5).

---

### Task 1: Scheduler options and overdue effort

**Files:**
- Create: `src/core/options.js`
- Modify: `src/core/scheduler.js`, `src/core/placement.js`, `src/core/index.js`
- Test: `test/core/options.test.js`, `test/core/scheduler.test.js`, `test/core/placement.test.js` (and any core/render test that relies on push-to-now)

**Interfaces:**
- Produces:
  - `resolveOptions(unit: string, definitions: { [name]: { values: string[], default: string } }, given?: object) → { options: object, problems: object[] }` in `src/core/options.js`. Unknown key → problem `{ code: 'invalid-option', message: "unknown <unit> option <key>", ids: [] }`; known key with a value outside `values` → `{ code: 'invalid-option', message: "<unit> option <key> must be one of 'a', 'b'; got '<value>'", ids: [] }` and the default is used. Missing keys take the default.
  - `SCHEDULER_OPTIONS` and `schedulerOptions(given) = resolveOptions('scheduler', SCHEDULER_OPTIONS, given)` exported from `scheduler.js` and re-exported from `src/core/index.js`.
  - `schedule(state, now = state.now ?? Temporal.Now.instant(), options = schedulerOptions().options)`.
  - `placeSequentially(state, entry, limitsOf, now, options)`; its result gains `overdueEffort: Temporal.Duration | null`.
  - `entry.overdueEffort`: Temporal.Duration or null, set for every entry by `schedule` (null for non-tasks, under `'pushToNow'`, and when zero); included in `schedule`'s `changed` detection.

- [ ] **Step 1: Write failing tests**
  - `options.test.js`: `resolveOptions('scheduler', defs, undefined)` → all defaults, no problems; `{ overdueEffort: 'pushToNow' }` keeps the other defaults; `{ overdueEfort: 'flag' }` → one `invalid-option` problem with message `unknown scheduler option overdueEfort`; `{ overdueEffort: 'x' }` → default used, message `scheduler option overdueEffort must be one of 'pushToNow', 'flag'; got 'x'`.
  - `scheduler.test.js`, new describe `overdueEffort`, with now `03-05`, task `from: 03-02`, effort `P2D`, progress 0, availability always:
    - default (`'flag'`): scheduled `03-02 → 03-04`, `overdueEffort` = `P2D`, one problem `{ code: 'overdue-effort', ids: ['A'] }`;
    - `'pushToNow'`: scheduled `03-05 → 03-07`, `overdueEffort` null, no such problem;
    - progress 50 under `'flag'`: done `03-02 → 03-03`, remaining directly after it `03-03 → 03-04`, `overdueEffort` = `P1D`;
    - progress 100: `overdueEffort` null, no problem;
    - done part ending after now (now `03-02T12:00Z`, progress 50 of `P2D` from 03-02): `overdueEffort` null;
    - task without `from` (`until: 03-04`, `P1D`, now 03-05) under `'flag'`: stays `03-03 → 03-04` with `overdueEffort` `P1D`; under `'pushToNow'`: moved to start at now.
  - Existing tests that assert placement at now (e.g. describe `schedule from now`): pass `{ ...schedulerOptions().options, overdueEffort: 'pushToNow' }` explicitly; do not weaken their assertions.

- [ ] **Step 2: Run** `pnpm vitest run test/core` — expect the new tests to FAIL (missing exports / wrong placement).

- [ ] **Step 3: Implement**
  - `resolveOptions` as specified.
  - Placement under `'flag'`: in `placeForward` the remaining effort's earliest start is the done part's end without `now`; in `placeBackward` skip the move of remaining effort to now (the `previousEnd` push), but keep `now` as the slack reference (`remainingEarliestStart`) for tasks without `from`, since they have no other earliest start. For tasks with `from`, `remainingEarliestStart` drops `now` under `'flag'`.
  - Overdue effort per PlannedSlot = available time of the remaining-effort intervals before now (`state.availability.measure`, clipped at now); summed per entry; null when zero. Only the final placement (`placeFinal`) writes `entry.overdueEffort` and the problem.
  - Update the doc comments of `schedule` and `placeSequentially` that say "no earlier than now".

- [ ] **Step 4: Run** `pnpm test && pnpm lint` — PASS.

- [ ] **Step 5: Commit** `feat: add scheduler options with overdue effort flagged by default`

---

### Task 2: chooseLatestEndBy and placeWithoutFrom

**Files:**
- Modify: `src/core/scheduler.js`, `src/core/placement.js`
- Test: `test/core/scheduler.test.js`

**Interfaces:**
- Consumes: `schedule(state, now, options)` and `placeSequentially(…, now, options)` from Task 1.

- [ ] **Step 1: Write failing tests** (new describes `chooseLatestEndBy` and `placeWithoutFrom`)
  - Chain A (`from: 03-02`, `P1D`) ← B (`from: endOf('A')`, `P1D`, `until: 03-03`): default → A `latestEndSetBy` `{ dependent: 'B' }`, A `latestEnd` `03-02`; `'ownUntil'` → A `latestEnd` null, `latestEndSetBy` null, B `latestEndSetBy` `{ until: … }`.
  - Group G with fixed `until: 03-04` and child C (`from: startOf('G')`, `until: endOf…` as existing group tests do): under `'ownUntil'` C gets no latest end from G.
  - `placeWithoutFrom: 'asEarlyAsPossible'`, now 03-05: task without `from` or `until`, `P2D` → `03-05 → 03-07`, no `missing-bound`; same with progress 50 → done `03-04 → 03-05`, remaining `03-05 → 03-06`; with `until: 03-06` → `late` problem; milestone without `from`/`until` → at 03-05; default `'asLateAsPossible'` keeps today's `missing-bound` for a task without `until`.

- [ ] **Step 2: Run** `pnpm vitest run test/core/scheduler.test.js` — FAIL.

- [ ] **Step 3: Implement**
  - `'ownUntil'`: `propagateBackward` imposes nothing (neither from tasks nor from groups); latest starts still come from own limits.
  - `'asEarlyAsPossible'`: a task without `from` is placed like one with `from`, its first PlannedSlot's earliest start being the start of the entry's whole done effort taken before now (`takeBefore(now, totalDone)`), or now with no done effort; `taskFailure` and `placeFixed` no longer require an `until` then; a milestone sits at now.

- [ ] **Step 4: Run** `pnpm test && pnpm lint` — PASS.

- [ ] **Step 5: Commit** `feat: add chooseLatestEndBy and placeWithoutFrom scheduler options`

---

### Task 3: Planner options, dragUnstartedBeforeNow, resizeKeeps

**Files:**
- Modify: `src/core/planner.js`, `src/core/index.js`
- Test: `test/core/planner.test.js`

**Interfaces:**
- Consumes: `resolveOptions` from Task 1.
- Produces: `PLANNER_OPTIONS`, `plannerOptions(given)` (exported, re-exported from `src/core/index.js`); `new Planner(state, options = plannerOptions().options)`; `planner.options` (read by Core's preview in Task 5).

- [ ] **Step 1: Write failing tests**
  - `clamp` of a move before now for a task without done effort: default `'allowAndFlag'` → no `now` limit, `from` kept; `'stopAtNow'` → clamped to now with `limit.description === 'now'` (today's expectation; move the existing tests to pass this option).
  - `resizeKeeps`: task `P4D`, progress 50; resize end +2d (effort `P6D`): default → progress 50; `'doneEffort'` → progress ≈ 33.333 (done stays `P2D`); shrink to `P1D` under `'doneEffort'` → progress 100; progress 0 → stays 0.

- [ ] **Step 2: Run** `pnpm vitest run test/core/planner.test.js` — FAIL.

- [ ] **Step 3: Implement** — `#startLimit` adds now only under `'stopAtNow'`; `#resize` under `'doneEffort'` writes `progress = min(100, done / newTotal × 100)`, done from `effortSplit` before the edit.

- [ ] **Step 4: Run** `pnpm test && pnpm lint` — PASS.

- [ ] **Step 5: Commit** `feat: add planner options for now limit and resize progress`

---

### Task 4: dragReferencing moveReferencedAlong

**Files:**
- Modify: `src/core/planner.js`
- Test: `test/core/planner.test.js`, `test/core/core.test.js`

**Interfaces:**
- Consumes: `Planner` options from Task 3.

- [ ] **Step 1: Write failing tests** (describe `moveReferencedAlong`; schedule after each apply)
  - Chain A (`from: 03-02`, `P1D`) ← B (`from: A.end + 1d`) ← C (`from: B.end`); move C +2d → A's fixed `from` is `03-04`, B and C bounds unchanged, C's grant `changed` contains `A` and `C`.
  - C with references to A and D (both fixed roots) → both shift.
  - Sibling S (`from: A.end`) moves with A.
  - Root without `from` (`until: 03-03`) → its fixed `until` shifts.
  - Moved entry holding a fixed `from` plus a reference → its own fixed `from` shifts too.
  - Entry without references → same result as `'addFixedFrom'`.
  - `clamp`: no reference limit; with `dragUnstartedBeforeNow: 'stopAtNow'` the drag is clamped so no shifted root without done effort starts before now.
  - Resize of C's start edge under `'moveReferencedAlong'` → today's `'addFixedFrom'` result.

- [ ] **Step 2: Run** `pnpm vitest run test/core/planner.test.js` — FAIL.

- [ ] **Step 3: Implement** in `#move`: distance = snapped new start − scheduled start; walk `from` references of each entry's first PlannedSlot transitively (visited set); roots are entries with a fixed `from` (shift every fixed `from`) or without any `from` (shift every fixed `until`); shift with exact nanoseconds; grant with all shifted ids plus the moved one. In `clamp`, skip reference limits under this value and translate root now limits by (moved start − root start).

- [ ] **Step 4: Run** `pnpm test && pnpm lint` — PASS.

- [ ] **Step 5: Commit** `feat: move referenced entries along on drag as an option`

---

### Task 5: Core#configure and Gantt options

**Files:**
- Modify: `src/core/core.js`, `src/gantt.js`, `src/render/view_modes.js` (`DEFAULT_OPTIONS` if needed)
- Test: `test/core/core.test.js`, `test/gantt.test.js`

**Interfaces:**
- Consumes: `schedulerOptions`, `plannerOptions`, `schedule(state, now, options)`, `new Planner(state, options)`.
- Produces: `new Core({ timeZone, now, scheduler, planner })`; `core.configure({ scheduler, planner }) → { changed, problems }` (validates, stores, rebuilds the Planner keeping its snap, reschedules, emits `change` with the `invalid-option` problems added); `core.schedulerOptions`, `core.plannerOptions` (resolved, read-only use). Gantt: `options.scheduler`, `options.planner`.

- [ ] **Step 1: Write failing tests**
  - Core: `load` uses stored scheduler options; `configure({ scheduler: { overdueEffort: 'pushToNow' } })` reschedules (an entry before now moves to now) and emits one `change`; `configure({ scheduler: { bad: 'x' } })` emits a change whose problems include `invalid-option`; `preview` honours planner options (`dragUnstartedBeforeNow: 'stopAtNow'` gives the `now` limit) and scheduler options.
  - Gantt: `new Gantt(el, spec, { scheduler: { overdueEffort: 'pushToNow' } })` places as configured; `updateOptions({ planner: { dragUnstartedBeforeNow: 'stopAtNow' } })` reaches `core.plannerOptions`; invalid option → `console.warn` and the change payload carries the problem.

- [ ] **Step 2: Run** `pnpm vitest run test/core/core.test.js test/gantt.test.js` — FAIL.

- [ ] **Step 3: Implement** — pass options on every `schedule` call (load, request, preview with the real now, setNow); construct the preview Planner with `this.#planner.options`; Gantt calls `core.configure` from the constructor (before load) and from `updateOptions` when either key is present, reporting problems like `#loadProblems`.

- [ ] **Step 4: Run** `pnpm test && pnpm lint` — PASS.

- [ ] **Step 5: Commit** `feat: configure scheduler and planner options through the chart`

---

### Task 6: Rename render's overdue to late

**Files:**
- Modify: `src/render/slack.js`, `src/render/bar.js`, `src/render/bars.js`, `src/styles/gantt.css`, `src/styles/theme.css`
- Test: `test/render/slack.test.js`, `test/render/chart.dom.test.js`

- [ ] **Step 1:** Rename `overdueFrom` → `lateFrom`, `overdueBy` → `lateBy`, `overdueLabel` → `lateLabel`, `overdueHint` → `lateHint`, `drawOverdue` → `drawLate`, `$overdue` → `$late`, `OVERDUE_BOUND_REACH` → `LATE_BOUND_REACH`, CSS classes `.overdue*` → `.late*` (`late-shade`, `late-label`, `late-bound-label`, …), `--g-overdue-color` → `--g-late-color`, and update tests and comments accordingly. `grep -rni overdue src test` must return nothing afterwards.

- [ ] **Step 2: Run** `pnpm test && pnpm lint && pnpm build` — PASS.

- [ ] **Step 3: Commit** `refactor: rename the overdue mark to late`

---

### Task 7: Overdue-effort mark

**Files:**
- Modify: `src/render/slack.js`, `src/render/bar.js`, `src/styles/gantt.css`, `src/styles/theme.css`
- Test: `test/render/slack.test.js`, `test/render/chart.dom.test.js`

**Interfaces:**
- Consumes: `entry.overdueEffort` (Task 1), chart now (`core.now()`), `progressEnd` from `render/progress.js`, `displayName`.
- Produces: `overdueEffortLabel(entry) → '<d> overdue' | null`, `overdueEffortHint(entry) → '<name> has <d> of remaining effort before now: record progress or move it later.' | null` in `slack.js` (durations in short form like `slackLabel`).

- [ ] **Step 1: Write failing tests**
  - `slack.test.js`: label `2d overdue` and hint `Draft has 2d of remaining effort before now: record progress or move it later.` for `overdueEffort` `P2D`, name `Draft`; null without overdue effort.
  - DOM: an entry with overdue effort draws `.overdue-effort` from the done part's end to now with `.overdue-effort-label` and a `<title>` holding the hint; an entry without draws none; under `scheduler: { overdueEffort: 'pushToNow' }` none.

- [ ] **Step 2: Run** `pnpm vitest run test/render` — FAIL.

- [ ] **Step 3: Implement** `drawOverdueEffort()` in `Bar.drawSchedulingMarks`, a rect clipped to the bar plus label and title; colour `--g-overdue-effort-color` in `theme.css`, rules in `gantt.css`.

- [ ] **Step 4: Run** `pnpm test && pnpm lint && pnpm build` — PASS; check the demo headless (Vivaldi over CDP, see the scratchpad `cdp-shot.mjs` or rewrite it) that the mark is visible and does not cover the bar label.

- [ ] **Step 5: Commit** `feat: mark overdue effort on bars`

---

### Task 8: Demo and docs

**Files:**
- Modify: `index.html`, `doc/dev/architecture.md`, `doc/dev/decisions.md`

- [ ] **Step 1:** Add a demo chart "Arbitration options" (a chain with a `from` in the past, one started task, one task without `from`) with one `<select>` per option listing its values; changing a select calls `gantt.updateOptions({ scheduler: {...} })` or `({ planner: {...} })`. Public API only.
- [ ] **Step 2:** `architecture.md`: the options per unit with their values and defaults, overdue effort as a Term, the late mark. `decisions.md`: options owned per unit (rejected: per-bound data, a central policies module); defaults put now below bounds (rejected: keep push-to-now); `dragAcrossBound` dropped (no soft `from` yet); `dragReferencing` values named after what a drag writes (rejected: `adjustOffset`); "overdue" renamed "late"; `resolveOptions` is generic so definitions stay in their units.
- [ ] **Step 3: Run** `pnpm test && pnpm lint && pnpm prettier-check && pnpm build` — PASS; headless check that every select changes the chart.
- [ ] **Step 4: Commit** `doc: describe arbitration options and add a demo chart`
