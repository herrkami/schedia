# Refinement Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Place only remaining effort from now on, label the slack and overdue marks, make dragging stop at its limit with a live preview, widen the scroll range, add DOM tests and rebuild the demo.

**Architecture:** `now` lives on the State and feeds the Scheduler's three phases (placement, backward pass, slack). `Core.preview(edit)` clamps an edit through the Planner and schedules a copy of the State; the renderer draws the result while dragging. Rendering changes stay in `src/render/` and read only core results.

**Tech Stack:** JavaScript (ES modules), Temporal (`temporal-polyfill`), SVG, Vite, Vitest, happy-dom 21.0.4 (new dev dependency).

**Spec:** [doc/dev/specs/2026-12-06-refinement-design.md](../specs/2026-12-06-refinement-design.md)

## Global Constraints

- Terms of steps 1–3 and the spec's Terms (now, done effort, remaining effort, preview, limit) are used exactly; no synonyms ("hook", "float", "buffer", "deadline" as a field name, "dependency" for a bound, bare "slot", "today" for now in new code).
- Layers: `time/` ← `spec/`, `core/`; `core/` ← `render/`; `gantt.js` imports all. `core/` never imports `spec/` or `render/`.
- Invalid input yields problems, never exceptions; a preview never throws for a malformed or unknown edit, it returns a rejection.
- A preview changes nothing in the State and emits no event.
- Tests never depend on the real clock: every test that schedules sets `now`.
- Public API: no redesign; legacy options are neither removed nor worked around (the demo may stop using them).
- New dev dependency versions at least two weeks old: `happy-dom` 21.0.4, pinned exactly.
- Every task adds tests; `pnpm test`, `pnpm lint`, `pnpm prettier-check` and `pnpm build` pass before each commit.
- Commits: `<type>: <subject>`, lowercase imperative, no trailing period, no attribution or Co-Authored-By line. Never commit `doc/dev/brainstorming_gantt.md`, `doc/dev/data_model.json` or `doc/dev/issues.md`.
- Names carry meaning; comments only for non-obvious facts.

## Review Focus

1. Now inside unavailable time (e.g. Saturday with weekday availability): the remaining effort starts at the next available instant, not at now itself. Test in Task 3.
2. Progress 100 with `from` in the past: the entry stays where it is, slack is `null`, no `late`. Test in Task 3.
3. A preview of an edit on an entry in a cycle, an unknown id or a group: returns a rejection, no throw, State untouched. Test in Task 6.
4. A drag hitting both the now limit and a reference limit: the later one wins and is the one described. Test in Task 6.
5. `setNow(null)` after a set instant: returns to the clock and reports the changed entries. Test in Task 3.

---

### Task 1: DOM test environment

**Files:**
- Modify: `package.json` (devDependency `"happy-dom": "21.0.4"`), `pnpm-lock.yaml`
- Create: `test/render/dom.js` (test helper), `test/render/chart.dom.test.js`

**Interfaces:**
- Produces: `mountGantt(stateSpec, options?) -> { gantt, wrapper }` in `test/render/dom.js`: creates a wrapper `<div>` in `document.body`, stubs `SVGElement.prototype.getBBox` (returns `{ x: 0, y: 0, width: 8 × text length, height: 12 }`), and returns `new Gantt(wrapper, stateSpec, options)`. DOM test files start with `// @vitest-environment happy-dom` and end in `.dom.test.js`; other tests keep the node environment.

- [ ] **Step 1:** `pnpm add -D happy-dom@21.0.4 --save-exact`.
- [ ] **Step 2: Write the tests** in `test/render/chart.dom.test.js`:
  - `'draws one bar wrapper per entry, by kind'`: a task, a milestone (`kind: 'milestone'`, `until`) and a group spanning the task → `.bar-wrapper[data-id]` for all three; the milestone's `.bar` has class `milestone`, the group's `group-bar`.
  - `'opens the popup on a click but not after a drag'`: dispatch `mousedown` + `mouseup` at the same `clientX` on a task's wrapper → the popup wrapper loses class `hide`; after hiding it, `mousedown` at x, `mousemove` to x + 40 and `mouseup` there → it stays hidden.
- [ ] **Step 3:** `pnpm vitest run test/render/chart.dom.test.js` passes. If the chart needs more layout stubs (e.g. `clientWidth`), add them to `mountGantt`, not to `src/`.
- [ ] **Step 4:** Commit: `test: run renderer tests in happy-dom`.

### Task 2: Sequential PlannedSlots

**Files:**
- Modify: `src/core/scheduler.js` (`placePlanned`, `scheduleForward`, `placeFinal`)
- Test: `test/core/scheduler.test.js`

**Interfaces:**
- Produces: placement rule used by Task 3: with `from`, a PlannedSlot's earliest start for placement is the later of its own earliest start and the previous PlannedSlot's end; without `from`, PlannedSlots are placed last to first and a PlannedSlot's latest end for placement is the earlier of its own latest end and the next PlannedSlot's start.

- [ ] **Step 1: Write the failing tests:**
  - `'an entry without from places its PlannedSlots back to back'`: one entry, two PlannedSlots of `P1D` each, both `until: [day('03-10')]` → ScheduledSlots `03-08..03-09` and `03-09..03-10`, no overlap.
  - `'an entry with from starts a PlannedSlot after the previous one'`: two PlannedSlots `P2D` from `03-01` and `P1D` from `03-02` → second at `03-03..03-04`.
- [ ] **Step 2:** Run, expect the first to FAIL (both PlannedSlots end at `03-10`).
- [ ] **Step 3:** Implement the rule above in both placing phases.
- [ ] **Step 4:** `pnpm test` passes.
- [ ] **Step 5:** Commit: `fix: place an entry's PlannedSlots one after another`.

### Task 3: Now and remaining effort

**Files:**
- Modify: `src/core/state.js` (`now`), `src/core/core.js` (`setNow`, `now`), `src/core/scheduler.js`, `src/core/propagators.js`, `src/gantt.js` (option `now`)
- Create: `src/core/progress.js`
- Test: `test/core/scheduler.test.js`, `test/core/progress.test.js`, `test/core/core.test.js`, `test/core/propagators.test.js` if present, every test helper that schedules

**Interfaces:**
- Consumes: Task 2's sequential placement.
- Produces:
  - `State#now: Temporal.Instant | null` (constructor option `now`, default `null`).
  - `schedule(state, now = state.now ?? Temporal.Now.instant())` in `scheduler.js`; one instant per run.
  - `Core#setNow(instant: Temporal.Instant | null) -> { changed: Set<string> }`: sets `state.now`, reschedules, emits `change` with `{ changed, problems }`.
  - `Core#now() -> Temporal.Instant`: `state.now ?? Temporal.Now.instant()`.
  - Facade option `now` (Instant or string parsed with the spec layer's `parseTime`), passed to `core.setNow` before loading.
  - `effortSplit(entry) -> Map<plannedId, { done: Temporal.Duration, remaining: Temporal.Duration }>` in `src/core/progress.js`: done effort = `progress / 100 ×` total effort, consumed in PlannedSlot order.
  - `latestStart(effort, latestEnd, availability, timeZone)` (takes the remaining effort instead of the PlannedSlot).

- [ ] **Step 1: Pin now in existing tests.** Every test helper that calls `schedule`, `Core.load` or `new Gantt` sets `now` to `2026-01-01T00:00:00Z` (before all test dates). `pnpm test` still passes before any scheduler change.
- [ ] **Step 2: Write the failing tests** (UTC, `TimeSet.always` unless stated; `now` = `day('03-05')`):
  - `effortSplit`: progress 50 on two PlannedSlots `P2D` + `P2D` → `{ done: P2D, remaining: PT0S }`, `{ done: PT0S, remaining: P2D }`; progress 25 on one `P4D` → `{ done: P1D, remaining: P3D }`.
  - `'remaining effort starts at now after the done part'`: from `03-01`, `P4D`, progress 50 → ScheduledSlots `03-01..03-03` and `03-05..03-07`.
  - `'a not-started entry whose from has passed starts at now'`: from `03-01`, `P2D`, progress 0 → `03-05..03-07`.
  - `'a fully done entry ignores now'`: from `03-01`, `P2D`, progress 100 → `03-01..03-03`, `slack` null, no `late` problem.
  - `'remaining effort without from starts at now when its latest end is too close'`: until `03-06`, `P4D`, progress 50 → remaining `03-05..03-07`, done part `03-03..03-05`, one `late` problem.
  - `'now inside unavailable time starts at the next available instant'`: availability weekdays only, now Saturday `2026-03-07`, from `03-02`, `P2D`, progress 0 → starts Monday `03-09`.
  - `'slack counts from now for the remaining effort'`: from `03-01`, `P2D`, until `03-10`, progress 0 → slack `P3D` (now `03-05` to latest start `03-08`).
  - `'a started entry meets a dependent's .start limit'`: A from `03-01`, `P4D`, until `03-20`, progress 25; B `from: [startOf('A', 'P1D')]`, `P1D`, until `03-02` → A's `latestEnd` stays `03-20` (with progress 0 it would be narrowed).
  - `'milestones and groups ignore now'`: milestone `from: [day('03-01')]` stays at `03-01`.
  - Core: `'setNow reschedules and reports changes'`: load A (from `03-01`, `P2D`) with now `03-01`; `setNow(day('03-05'))` → `changed` has A and `change` fired once; `setNow(null)` → A placed from the clock (`Temporal.Now`), `changed` has A.
- [ ] **Step 3:** Run, expect FAIL.
- [ ] **Step 4: Implement** the spec's section 1 rules in the three phases:
  - Phase 1 and 3 placement: done part as today (with `from`) or directly before the remaining effort (without `from`); remaining effort from the latest of earliest start, now and done end (with `from`), or backwards from the latest end and moved to start at now when it would start before (without `from`). Fully done PlannedSlots ignore now. Milestones and groups ignore now.
  - Phase 2: `latestStart` with the remaining effort; `limitFromDependent` returns `undefined` for a `.start` reference to a PlannedSlot with done effort.
  - Slack: `slackBetween(latestOf([earliestStart, now, doneEnd]), latestStart, …)` per PlannedSlot with remaining effort (`doneEnd` only with `from`); `null` when fully done.
- [ ] **Step 5:** `pnpm test` passes.
- [ ] **Step 6:** Commit: `feat: place only remaining effort from now on`.

### Task 4: What sets the latest end

**Files:**
- Modify: `src/core/scheduler.js`, `src/core/index.js` (export `describeBound`)
- Test: `test/core/scheduler.test.js`

**Interfaces:**
- Produces: `entry.latestEndSetBy: { until: bound } | { dependent: string } | null`, written by the Scheduler next to `latestEnd` (for the last PlannedSlot), `null` when `latestEnd` is null. Included in the `changed` comparison. `describeBound` exported from `core/index.js`.

- [ ] **Step 1: Write the failing tests:**
  - own until wins a tie: A until `03-10`, B `from: [endOf('A')]`, B until `03-13`, `P3D` → A's limit from B is `03-10` too → `{ until: day('03-10') }`.
  - a dependent sets it: same with B until `03-12` → A `{ dependent: 'B' }`.
  - through a group: A from `03-01`, `P1D`, no until; group G `from: [startOf('A')]`, `until: [endOf('A')]`; C `from: [endOf('G')]`, `P1D`, until `03-05` → A `{ dependent: 'G' }`.
  - no latest end → `null`.
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Record the cause where phase 2 narrows `latestEnd` (`impose` carries the dependent's id; a group passes its own id).
- [ ] **Step 4:** `pnpm test` passes.
- [ ] **Step 5:** Commit: `feat: record what sets each entry's latest end`.

### Task 5: Now line and labelled marks

**Files:**
- Modify: `src/render/grid.js` (now line), `src/render/chart.js` (`scrollToNow`, `extentOrNow` use `core.now()`), `src/render/slack.js`, `src/render/bar.js`, `src/styles/gantt.css`, `src/styles/theme.css`
- Test: `test/render/slack.test.js`, `test/render/chart.dom.test.js`

**Interfaces:**
- Consumes: `Core#now()` (Task 3), `entry.latestEndSetBy`, `describeBound` (Task 4).
- Produces (pure, in `slack.js`):
  - `slackLabel(entry) -> string | null`: `'+2d slack'` (short duration form) for positive slack, else null.
  - `overdueLabel(entry) -> string | null`: `'1d late'` from `lateness`, else null.
  - `latestEndLabel(entry, timeZone) -> string | null`: `'until <describeBound>'` or `'for <id>'`.
  - `slackHint(entry)`, `overdueHint(entry, timeZone) -> string`: the spec's hover sentences, e.g. `'Review can start up to 2d later without missing an until.'`, `'Polish ends 1d after its latest end (until 2026-03-12): shorten it or move it earlier.'`
- Produces (DOM): the now line keeps classes `current-highlight` / `current-ball-highlight` and gains a `.now-label` reading `now`; slack line `.slack-line` (dashed) with `.slack-tick` and `.slack-label`; `.overdue-label` inside the shade, `.overdue-bound-label` above the bound line. Labels that do not fit their line or shade are not drawn (`getBBox` width vs available width).

- [ ] **Step 1: Write the failing tests:** pure label and hint functions with the examples above (name a fixed `until` and a dependent); DOM: with `now` option set, `.current-highlight` sits at `dateToX(now)` and `.now-label` exists; a late entry has `.overdue-label` text `1d late` and `.overdue-bound-label` text `until …`; a slack entry has `.slack-tick` at the latest end x.
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Implement; replace every `Temporal.Now.instant()` in `src/render/` with `chart.core.now()`. Style per spec section 3: slack labels small and muted (`--g-slack-line-color`), overdue labels in `--g-critical-color`, both themes.
- [ ] **Step 4:** `pnpm test` and `pnpm build` pass; check both themes in the demo (`pnpm host`).
- [ ] **Step 5:** Commit: `feat: label slack and overdue marks and draw the now line at now`.

### Task 6: Clamped edits and Core.preview

**Files:**
- Modify: `src/core/planner.js` (`clamp`), `src/core/state.js` (`copy`), `src/core/core.js` (`preview`)
- Test: `test/core/planner.test.js`, `test/core/core.test.js`

**Interfaces:**
- Consumes: `schedule(state, now)` (Task 3), `latestEndSetBy` (Task 4).
- Produces:
  - `State#copy() -> State`: same `timeZone`, `timeSets`, `availability`, `now`; entries shallow-copied (`{ ...entry }`) so scheduling the copy never touches the original's entries.
  - `Planner#clamp(edit, now) -> { edit, limit: { instant, description } | null } | { granted: false, rejection }`: for `move` and `resize` with `from`, the start is raised to the latest `from` reference limit (description as in `before-reference`, via `describeBound`) and, for an entry with no done effort, to now (description `'now'`); the later wins. Without `from`, a `move`'s start (end minus kept span) is raised to now for an entry with no done effort. A resize keeps at least one snap step (`non-positive-effort` clamps). Other rejections pass through unchanged.
  - `Core#preview(edit) -> { granted: false, rejection } | { granted: true, edit, limit, entries: Map<string, { scheduled, latestEnd, slack, latestEndSetBy }> }`: clamp, apply to `state.copy()` with a Planner sharing the snap, `schedule(copy, this.now())`, return the entries whose values differ from the real State. No event, State untouched.

- [ ] **Step 1: Write the failing tests:**
  - clamp: B `from: [endOf('A', 'P1D')]`, A ends `03-05`, move B to `03-02` → edit start `03-06`, limit `{ instant: 03-06, description: 'A.end + 1d' }`.
  - clamp: now `03-08` later than the reference limit → start `03-08`, description `'now'`.
  - clamp: entry with progress 50 → not raised to now.
  - preview: moving A later by 2 days → `entries` has A and its dependent B with moved `scheduled`; `core.state.entry('A')` unchanged; no `change` listener call.
  - preview: move of a group, unknown id, malformed edit → `granted: false`, no throw.
  - preview: progress edit to 75 on A → A's previewed end earlier.
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm test` passes.
- [ ] **Step 5:** Commit: `feat: preview edits clamped to their limit`.

### Task 7: Live drag preview

**Files:**
- Modify: `src/render/bars.js`, `src/render/bar.js`, `src/styles/gantt.css`
- Test: `test/render/bars.test.js`, `test/render/chart.dom.test.js`

**Interfaces:**
- Consumes: `Core#preview` (Task 6), labelled marks (Task 5).
- Produces: `Bar#showPreview(values | null)`: draws the bar from `{ ...realEntry, ...values }` (marks included), `null` returns to the real entry. Bars draws a `.drag-limit` line with a `.drag-limit-label` (the limit's description) in the dragged row while the preview is clamped.

- [ ] **Step 1: Write the failing DOM tests:**
  - dragging B (`from: 'A.end'`) left past A's end: during `mousemove` B's bar x equals `dateToX(A's end)` and `.drag-limit-label` reads `A.end`; after `mouseup` B's `planned[0].from` resolves to A's end (no jump back).
  - dragging A longer: during `mousemove` B's bar x has moved with A's new end, before `mouseup`.
  - a drag returned to its start sends no request (no `change` event).
  - dragging the progress handle: the bar's end moves during `mousemove`.
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Implement: one `core.preview` per change of the snapped instant; on release `core.request(preview.edit)` (through the existing `_send`); `showPreview(null)` for bars that leave the preview's `entries`. If one preview takes longer than 16 ms on the demo, run at most one per animation frame.
- [ ] **Step 4:** `pnpm test`, `pnpm build` pass; drag in the demo.
- [ ] **Step 5:** Commit: `feat: show a drag's limit and consequences while dragging`.

### Task 8: Scroll range

**Files:**
- Modify: `src/render/viewport.js`, `src/render/chart.js`, `src/gantt.js` (re-render when a change leaves the range)
- Test: `test/render/viewport.test.js` (create), `test/render/chart.dom.test.js`

**Interfaces:**
- Produces: `Viewport#fitRange(start, end, marginPx)`: keeps `anchorDate`, sets `svgCenterPx` and the SVG width so that `start` and `end` lie at least `marginPx` inside, never below 10000 px per side. `getSvgWidthPx()` returns that width (no longer `2 × svgCenterPx`). Chart calls it on render with the earliest and latest of the core's extent, `core.now()` and the `bounds` limits, and `marginPx` = container width.

- [ ] **Step 1: Write the failing tests:** `fitRange` with an end 60000 px right of the anchor → width ≥ 60000 + margin + center; with a start 15000 px left → `svgCenterPx` ≥ 15000 + margin and `dateToX(start)` ≥ margin; small range → 10000 per side. DOM: entries spanning two years in Hour view → `dateToX(last end)` < SVG width.
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Implement; on a `change` whose new extent leaves the range minus margin, the facade re-renders keeping the scrolled-to date.
- [ ] **Step 4:** `pnpm test`, `pnpm build` pass.
- [ ] **Step 5:** Commit: `feat: size the scroll range to the entries and now`.

### Task 9: Demo

**Files:**
- Modify: `index.html`

- [ ] **Step 1:** Rebuild the demo around the current features, one section each: entries and kinds; availability (weekday hours); references, slack and overdue; progress and now; dragging (limits and live preview). Dates relative to the current day (a `day(n)` helper from `Temporal.Now`), so now is meaningful. Drop Frappe leftovers that no longer fit (standing permission); keep using the current public API.
- [ ] **Step 2:** `pnpm build`; open `http://localhost:5173`: no console errors, every section renders, drags behave as in Task 7.
- [ ] **Step 3:** Commit: `chore: rebuild the demo around the current features`.

### Task 10: Docs

**Files:**
- Modify: `README.md`, `doc/dev/architecture.md`, `doc/dev/decisions.md`

- [ ] **Step 1:** Architecture: `now`, `effortSplit`, remaining-effort placement, `latestEndSetBy`, `Planner#clamp`, `State#copy`, `Core#preview` / `setNow` / `now`, labelled marks and classes, drag preview, `Viewport#fitRange`, DOM tests. README: now and progress, labelled marks, interactive dragging.
- [ ] **Step 2:** decisions.md, each with why and rejected alternatives from the spec: step 4 paused for a refinement step; now on the State, not in the spec; remaining effort from now (rejected: placing done and remaining without a now); labelled marks (rejected: room-and-flag, hover-only cards); preview in the core (rejected: real edits while dragging, renderer-side clamping); stop at the limit plus live consequences (rejected: verdict then snap back); sequential PlannedSlots; scroll range fitted to the extent (endless axis deferred); happy-dom for DOM tests. Mark step "Refinement" done in the roadmap.
- [ ] **Step 3:** Commit: `doc: describe now, labelled marks and interactive dragging`.
