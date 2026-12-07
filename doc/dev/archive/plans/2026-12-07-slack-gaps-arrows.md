# Slack, Gaps and Arrows Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Placement instead of written dates, usable slack on both sides, gap bars with handles, edge-to-edge arrows and their hover texts.

**Architecture:** Task 1 renames the Scheduler step so "placement" is free; a dedicated naming review follows it. Tasks 2–6 change the core: the `placement` field, the allowed edges and slack estimate (`allowedEdgesOf`, `slackOf` with `before`/`after`), the placement writer, the preview's refusal, `move_writes` and the `gap` edit. Task 4c steps drags through the preview (revised 2026-12-07, spec `2026-12-07-drag-stops-design.md`; the superseded exact slack is on branch `exact-slack`). Tasks 7–10 draw: slack lines on both sides, gap bars, gap handles, edge arrows. Task 11 updates the demo and docs.

**Tech Stack:** JavaScript ES modules, Temporal via `src/time/temporal_utils.js`, `TimeSet`, Vitest + happy-dom, pnpm.

**Spec:** `doc/dev/specs/2026-12-06-editing-and-visuals-design.md` (Terms, The look, Editing, Plans 2, Tests, Docs), amended by `doc/dev/specs/2026-12-07-drag-stops-design.md` (drag stops, display slack; it wins where they differ). Builds on plan 1 (`doc/dev/plans/2026-12-07-drag-feel.md`): gap-handle drags use its feel (`magnetic`, `rubber`, `Bars#setDragOffset`, `Motion`).

## Global Constraints

- Layers: `time/` ← `spec/`, `core/`; `core/` ← `render/`; `render/` ← `input/`; `gantt.js` imports all. `core` never imports `spec`, `render` or `input`; `render` never imports `spec` or `input`.
- Terms (spec, Terms section), exact:
    - **placement** (field `placement`): `'+2d'` = the scheduled start 2d after the earliest allowed start; `'-2d'` = the scheduled end 2d before the latest allowed end. Available time (elapsed time for milestones). Never a limit; gives way rather than make the bar late.
    - **earliest allowed start / latest allowed end**: from the entry's own limits, anchors resolved against the anchored entries' scheduled edges (not their windows).
    - **slack before / slack after**: an estimate, without guarantee, of how far a drag can move the bar earlier / later (drag-stops spec, "Slack for display"). Drags stop exactly through stepping, not through slack. The window stays computed (conflicts) but is not drawn.
    - **critical**: slack after ≤ 0. **cause** of a drag stop: the limit that refused the step.
    - **refusal**: a step a drag may not take: a new `late` or `conflict`, a rejection, or the dragged edge not landing where the step asked.
    - **gap bar**, **slack line**.
    - Never "room", "leeway", "float", "holds"; "place"/"placed" only for the placement field after Task 1.
- `slackOf(state, entry) → { before, after }` (Durations or null; renamed from `earlier`/`later`).
- Options: renderer `arrows: 'edges' | 'entries'` (default `'edges'`); Planner option `move_writes: 'placement' | 'gap'` (default `'placement'`), facade option `move_writes`, passed to the Core with `Core#setMoveWrites(mode)` (like `setSnap`) and copied into the preview's Planner.
- Problem / rejection codes: `before-anchor` becomes `outside-slack` (a placement or gap below zero); new `unknown-anchor`; reuse `non-exact-gap` and `invalid-edit`. `late` problems gain `limit` and `edge`; `conflict` problems gain `limits`.
- Drags add no limit: a move or resize writes a placement. Accepted consequences (user, 2026-12-07): a fixed earliest start can't be dragged earlier; a `start: { at }` entry can't be moved.
- Gap edit: `{ type: 'gap', id, edge: 'start' | 'end', list: 'earliest' | 'latest', ref: '<id>.<start|end>', gap }`; the facade accepts `gap` as a spec duration (`'2d'`).
- Labels and texts (exact): slack labels `1d` on both sides (no sign); bar hover `Content has 1d slack before and 2d slack after.`; arrow hover `Content starts at least 1d after end of Design.` / `Content ends at least 1d before start of Launch.`; gap bar hover: the arrow sentence plus ` Drag its handle to change the gap.`
- Commits: `<type>: <subject>`, imperative, lowercase, no trailing period, no attribution lines. Never stage `doc/dev/brainstorming_gantt.md`, `doc/dev/data_model.json`, `doc/dev/issues.md`.
- Every task ends with `pnpm test` and `pnpm lint` green; render or CSS tasks also `pnpm build`. Decisions go in `doc/dev/decisions.md` (Task 11 collects them; tasks add theirs when they settle something the spec leaves open).

## Review Focus

1. The "Limits, slack and late" demo case (Translate resized to 2d and moved 1d later): late and no slack after (Task 3); a drag can't make it later (Task 4c).
2. A drop onto exactly the earliest allowed start writes no placement (or `+0`), and reloading the formatted spec gives the same chart (Task 2, Task 4).
3. Weekends between the earliest allowed start and the bar: `+2d` placement means 2 days of available time, and slack before shows `2d` (Task 2, Task 3); a fast drag released over a weekend lands where it was let go (Task 4c).
4. A gap handle drag on a milestone and on an entry scheduled from its end (`before` anchor in `end.latest`) (Task 6, Task 9).
5. `arrows: 'edges'` with a start-to-start anchor whose target lies left of the source: the loop route still leaves and enters horizontally (Task 10).

---

### Task 1: Rename the Scheduler step

**Files:**

- Rename: `src/core/placement.js` → `src/core/schedule_entry.js`; `test/core/placement.test.js` → `test/core/schedule_entry.test.js`
- Modify: `src/core/scheduler.js`, `src/core/derived.js`, `src/core/planner.js`, `doc/dev/architecture.md`, `README.md`

**Interfaces:**

- Produces: `scheduleEntry(state, entry, limitsOf)` (was `placeEntry`), and internal names without "place" (`scheduleForward`, `scheduleBackward`, `scheduleFrom`, `scheduleBefore`, `scheduleAll` in `scheduler.js`, …). `lateProblems`, `missedEndLatest` keep their names. Prose: "placed from its end" → "scheduled from its end", "placed as early as possible" → "scheduled as early as possible". Dated records (`decisions.md`, the specs and plans) keep their wording; add one line to `decisions.md`: the Scheduler step was renamed from placement to scheduling so that "placement" names the field.

- [ ] **Step 1:** `git mv` both files, rename identifiers and comments (`grep -rn -i -w "plac[a-z]*" src test doc/dev/architecture.md README.md`; only `$placeholder` in `gantt.js` stays).
- [ ] **Step 2:** `pnpm test`, `pnpm lint`; expected PASS with the same test count.
- [ ] **Step 3: Commit** — `refactor: rename the scheduler's placement step to scheduling`
- [ ] **Step 4: Naming review (controller).** Dispatch a dedicated naming reviewer (fresh subagent, Sonnet) on the Task 1 diff plus the spec's Terms section and `architecture.md` Terms: checks that every renamed identifier and phrase is precise and consistent, that no "place" remains for the Scheduler step, and that the new names do not collide with existing ones. Fix its findings before Task 2.

### Task 2: The `placement` field

**Files:**

- Modify: `src/spec/entry.js`, `src/spec/values.js` (if a parser helper is needed), `src/core/schedule_entry.js`, `src/core/scheduler.js`
- Test: `test/spec/entry.test.js`, `test/core/schedule_entry.test.js`, `test/core/scheduler.test.js`

**Interfaces:**

- Produces: spec `placement: '+2d' | '-2d'` on tasks and milestones (invalid on groups: `invalid-spec`; months or years: `invalid-spec`, like gaps); internal `entry.placement = { sign: 1 | -1, duration: Temporal.Duration } | null`; `formatEntry` writes it back as `'+2d'` / `'-2d'` (omitted when null or zero).
- Scheduler: `limitsOf` keeps returning the resolved earliest start (the earliest allowed start) and end latest; `scheduleForward` starts the first PlannedSlot at `take(earliestStart, duration)` in available time for `sign 1` (elapsed for milestones) but no later than the start that ends at the end latest (`takeBefore(endLatest, effort)`), so it gives way rather than be late; `scheduleBackward` ends the last PlannedSlot `takeBefore(endLatest, duration)`, no earlier than the earliest start if any. A `+` placement without an earliest start or a `-` one without a latest end is ignored with the problem `unusable-placement` (`<id> has a placement but no earliest start` / `… no latest end`).

- [ ] **Step 1: Write failing tests:**
    - parse/format round trip of `'+2d'`, `'-1d 4h'`; `placement: '+1mo'` and on a group → `invalid-spec`.
    - `+2d` after `A.end` (A ends Mon 00:00, weekdays availability): starts Wed; with A ending Fri: starts Tue (weekend skipped).
    - `+3d` with `end.latest` 1d after the earliest start allows only effort: starts so it ends at the latest end (no `late` problem).
    - `-1d` on an entry with only `end.latest`: ends 1d before it.
    - Moving A (reload with A later) keeps the 2d after A.
    - `-1d` without a latest end → `unusable-placement`, scheduled as without placement.
- [ ] **Step 2–4: Run** (`pnpm vitest run test/spec/entry.test.js test/core`), implement, run.
- [ ] **Step 5: Commit** — `feat: add placement inside the slack`

### Task 3: Allowed edges and the slack estimate

Revised 2026-12-07. Reference: `allowedEdgesOf` and `resolvedLimits` on branch `exact-slack` (`src/core/derived.js`, `src/spec/entry.js`); don't cherry-pick, those commits mix in the exact slack.

**Files:**

- Modify: `src/core/derived.js`, `src/core/scheduler.js` (store `resolvedLimits` per PlannedSlot while scheduling), `src/spec/entry.js` (initialise `resolvedLimits: null`), `src/core/index.js`, `src/render/bar.js`, `src/render/slack.js`
- Test: `test/core/derived.test.js` (create), `test/core/scheduler.test.js`, `test/core/termination.test.js`, `test/render/slack.test.js`

**Interfaces:**

- Produces:
    - `allowedEdgesOf(state, entry) → { earliestAllowedStart: { instant, limit } | null, latestAllowedEnd: { instant, limit } | null } | null`: from the entry's own limits, anchors resolved against scheduled edges (as the Scheduler resolved them on its last run: `resolvedLimits`). `limit` is the limit that sets it, for causes. Null for groups.
    - `slackOf(state, entry) → { before, after }` (Durations or null per side; renamed from `earlier` / `later`), per the drag-stops spec: `after` is the least distance, over the entry and every entry it pushes through `earliest` anchors (transitively, `state.dependents`), from its scheduled edge to its own `latest` limits resolved against scheduled edges; `before` is the least of the distance from `earliestAllowedStart` to the scheduled start and, for every entry with a `latest` anchor on this entry's edges, its distance to that limit. Available time (elapsed for milestones). Null for groups and unscheduled entries. O(entries pushed); not called by `Core#preview`.
    - Render callers switch to `before` / `after` (no drawing change yet).
- [ ] **Step 1: Write failing tests:**
    - The demo case: A `start.earliest: 2026-12-07`, effort 2d; C after A, `end.latest: M.start`, 5d; D `start.earliest: ['A.end', '2026-12-10']`, `end.latest: '2d after A.end'`, effort 2d; M milestone `end.latest: 2026-12-20`. `slackOf(D).after` ≤ 0 (today P5D).
    - A → B (B after A, B `end.latest` 3d after B's scheduled end): `slackOf(A).after` = 3d.
    - B's `before` is the smaller of its distance to its earliest allowed start and an X with `end.latest: before B.start`.
    - Weekend between earliest allowed start and the start: `before` counts available time; `allowedEdgesOf(B).earliestAllowedStart.limit` is the anchor.
    - Groups: `slackOf` and `allowedEdgesOf` null.
- [ ] **Step 2–4: Run, implement, run.**
- [ ] **Step 5: Commit** — `feat: estimate slack before and after from the scheduled edges`

### Task 4a: The placement writer

Revised 2026-12-07. Reference: `#placementAt`, `#writePlacement`, `#move`, `#resize` on `exact-slack` (`src/core/planner.js`), without its bounds (`#boundsOf`, `#outsideBounds`, slack stops).

**Files:**

- Modify: `src/core/planner.js`
- Test: `test/core/planner.test.js`, `test/core/core.test.js`

**Interfaces:**

- Consumes: `allowedEdgesOf` (Task 3), `entry.placement` (Task 2).
- Produces:
    - `#move` (placement mode): an entry scheduled forward gets `placement = { sign: 1, duration: available time from earliestAllowedStart to the new start }`; scheduled from its end gets `sign: -1`, the new end keeping the available time between start and end (not the elapsed span). Zero → `null`. Limits stay.
    - `#resize` writes the placement the same way for the edge the entry is scheduled from; effort changes as today. No fixed start is written.
    - A placement below zero is rejected `outside-slack` (`<id> cannot move past where its slack ends (<describeLimit>)`, ids with the limit's ref), with the limit from `allowedEdgesOf`. An entry with neither side keeps today's fixed-limit move.
    - `Planner#clamp` keeps snapping and minimum length only; the earliest-anchor stop and `before-anchor` go.
- [ ] **Step 1: Write failing tests:** a move of B (after A) by 2d writes `+2d` and keeps `start.earliest: ['A.end']`; the formatted spec shows `placement: '+2d'`; moving back to A's end clears it; a move before A's end is rejected `outside-slack` naming `A.end`; an entry scheduled from its end gets `-…` and across a weekend keeps its available time; a resize end writes no fixed start; a fixed earliest start can't be moved earlier (`outside-slack`). Replace the `before-anchor` tests.
- [ ] **Step 2–4: Run, implement, run.**
- [ ] **Step 5: Commit** — `feat: write a placement on move and resize`

### Task 4b: The preview's refusal

**Files:**

- Modify: `src/core/core.js`, `src/core/schedule_entry.js` (`lateProblem` carries `limit`, `edge`), `src/core/windows.js` (`conflictProblem` carries `limits`)
- Test: `test/core/core.test.js`, `test/core/scheduler.test.js`

**Interfaces:**

- Produces:
    - `Core` keeps the problems of its last `load` / `request` / `setNow`.
    - `Core#preview(edit)` adds `refusal: { cause } | null`. Refused, in this order: the Planner's rejection (its `limit` when it carries one: `outside-slack`, a negative `gap`); a new `late` or `conflict` (not among the kept problems; same = same code, ids and, for `late`, `limit` and `edge`; for `conflict`, the same set of limits): its limit, for a conflict its first limit on the edited entry, else its first; the edited edge (move: start; resize: the given edge) scheduled elsewhere than the edit asked: `allowedEdgesOf`'s `earliestAllowedStart` limit when it landed later, the entry's earliest-resolving end `latest` limit when it landed earlier. `cause = { instant, limit }`. A rejected edit still returns `granted: false` with its rejection, plus `refusal`.
    - `Core#step(instant, direction) → Temporal.Instant`: one snap step later (1) or earlier (−1), from `Planner#step`.
    - `preview.cause` (the old clamp cause) goes; `Bars` reads `refusal.cause`.
- [ ] **Step 1: Write failing tests:** a step that makes a dependent newly late is refused with that limit; an entry already late moved later is not refused; a `+` placement that gives way (end at its latest) is refused with the end limit; a move before the earliest allowed start is refused with that anchor; a conflict keeps its identity across two previews; `late` problems carry `limit` and `edge`.
- [ ] **Step 2–4: Run, implement, run.**
- [ ] **Step 5: Commit** — `feat: report what refuses a previewed edit`

### Task 4c: Step drags through the preview

**Files:**

- Modify: `src/input/drag.js`, `src/render/bars.js` (`_drawDragCause`: label by `describeLimit`, link via `lateLimitEdge`)
- Test: `test/input/drag.test.js`, `test/input/input.dom.test.js`, `test/core/drag_stops.test.js` (from `exact-slack`, rewritten against `Core#preview` stepping), `test/setup.js` + `vite.config.js` (cherry-pick `bbe7ee8` first)

**Interfaces:**

- Consumes: `Core#preview` refusal, `Core#step` (Task 4b).
- Produces: the drag state keeps `accepted` (last checked position, with its preview) and `target` (the pointer's snapped position). A `requestAnimationFrame` loop moves `accepted` one `Core#step` toward `target` per check while within `STEP_BUDGET_MS = 8` per frame, at least one check per frame; it pauses at the target or at a refusal and resumes when the target changes. `state.clamped` is true while a refusal stands (rubber band from the accepted position; settle and glide use it). Release checks the remaining steps at once, then requests the accepted edit. Moves and both resize edges; progress drags stay as they are.
- [ ] **Step 1: Write failing tests:** pure stepping with a stub core: stops at the first refused step even when a later step would pass (non-monotone); a jump of 5 steps checks all 5; returns when the target moves back; release checks the rest and requests the edit at the drop when nothing refuses; the budget runs at least one check. DOM: a fast drag released past a dependent's latest limit ends at the step before; the cause line shows the limit. `drag_stops.test.js`: no stopped drag makes anything newly late.
- [ ] **Step 2–4: Run, implement, run;** headless browser check of the demo (memory "Headless Vivaldi"): a long drag at the largest demo chart stays responsive.
- [ ] **Step 5: Commit** — `feat: stop drags at the first step the scheduler refuses`

### Task 5: `move_writes: 'gap'`

**Files:**

- Modify: `src/core/planner.js`, `src/core/core.js`, `src/gantt.js`, `src/render/view_modes.js`
- Test: `test/core/planner.test.js`, `test/gantt.test.js`

**Interfaces:**

- Produces: `Planner#setMoveWrites(mode)`, `Core#setMoveWrites(mode)` (also used for the preview's Planner copy), facade option `move_writes` (default `'placement'`, applied in `setupOptions` / `updateOptions`). In `'gap'` mode a move changes the gap of the own anchor that sets the earliest allowed start (latest allowed end for an entry scheduled from its end) by the moved distance, measured in its `gapIn` TimeSet or calendar time; the placement stays. Shrinking below zero is rejected `outside-slack` with that anchor, so the stepping stops there (Task 4b). If an own time sets it, the move writes the placement.
- [ ] **Step 1: Write failing tests:** grow `1d after A.end` to `3d` by a 2d move; shrink to zero, then `outside-slack`; a gap `in: 'office'` grows by office time; an own time cause falls back to placement; an entry scheduled from its end with `1d before L.start` grows its gap when moved earlier; facade `move_writes: 'gap'` reaches the Planner (request via `gantt.core`).
- [ ] **Step 2–4: Run, implement, run.**
- [ ] **Step 5: Commit** — `feat: add move_writes to let a move rewrite the gap`

### Task 6: The `gap` edit

**Files:**

- Modify: `src/core/planner.js`, `src/gantt.js` (facade parses `gap` durations)
- Test: `test/core/planner.test.js`, `test/gantt.test.js`

**Interfaces:**

- Produces: Planner edit `{ type: 'gap', id, edge, list, ref, gap: Temporal.Duration }` on the first start / last end: writes the gap of that anchor (keeps `gapIn`); `unknown-anchor` when the edge has no such anchor, `non-exact-gap` for months or years, `invalid-edit` for a negative gap. The `invalid-edit` rejection of a negative gap carries that anchor as `limit`, so a gap-handle drag is refused there with it as cause (Task 4b). The bar follows through the scheduler (the gap sets the earliest allowed start; the placement stays).
- [ ] **Step 1: Write failing tests:** grow and shrink a gap; each error code; `in` kept; a milestone's gap; facade `gantt.core.request` via the facade's request path with `gap: '2d'`.
- [ ] **Step 2–4: Run, implement, run.**
- [ ] **Step 5: Commit** — `feat: add the gap edit`

### Task 7: Slack lines on both sides

**Files:**

- Modify: `src/render/slack.js`, `src/render/bar.js`, `src/styles/gantt.css`
- Test: `test/render/slack.test.js`, `test/render/chart.dom.test.js`

**Interfaces:**

- Produces: `slackLines(entry, slack, gapEnds, toX) → { before?: { x1, x2 }, after?: { x1, x2 } }`: each line from the outer end of the gap bar on that side (or the bar edge) to where that side's slack ends, shifted by the gap; none when that side's slack ≤ 0. `slackLabel(duration) → '1d'`. `slackHint(entry, slack) → 'Content has 1d slack before and 2d slack after.'` (a side without slack reads `0d`). `.slack.before` and `.slack.after` groups, each with line, tick, label (removed when it does not fit). Critical class from `isCritical(slack.after)`.
- `slack` is `slackOf`'s estimate (Task 3).
- Deferred from plan 1: the late shade's existence is decided from the snapped preview and lags the shown bar by up to half a step (leftward drags); decide it from the shown end once core exposes the entry's own latest limit.
- [ ] **Step 1: Write failing tests:** pure geometry with and without gaps on each side; labels; hint text; DOM: an entry with slack on both sides draws two `.slack` groups with labels `2d` and `1d`; the Translate demo case draws no slack after.
- [ ] **Step 2–4: Run, implement, run;** `pnpm build`.
- [ ] **Step 5: Commit** — `feat: draw slack before and after the bar`

### Task 8: Gap bars

**Files:**

- Create: `src/render/gaps.js` (pure geometry), `test/render/gaps.test.js`
- Modify: `src/render/bar.js`, `src/styles/gantt.css`, `src/styles/theme.css`

**Interfaces:**

- Produces: `gapBars(entry, state, toX) → { side: 'start' | 'end', limit, x1, x2 }[]` for `after` anchors in the first start's `earliest` (`[start − gap, start]`) and `before` anchors in the last end's `latest` (`[end, end + gap]`), gaps with `gapIn` spanning `takeBefore` / `take` of that TimeSet from the edge, none for zero gaps or groups. Bar draws `.gap-bar` rects (same height and corner radius as the bar, a waist of a few px, very faint: `--g-gap-opacity`), a `.gap-label` (`1d`) when it fits, a `<title>` with the gap hover text. They belong to the bar group and move with it (plan 1's shown offsets included).
- [ ] **Step 1: Write failing tests:** geometry for both sides, a TimeSet gap over a weekend, several gaps on one edge, a milestone (both sides of the diamond), none for `before` in `earliest`; DOM: hover text `Content starts at least 1d after end of Design. Drag its handle to change the gap.`
- [ ] **Step 2–4: Run, implement, run;** `pnpm build`.
- [ ] **Step 5: Commit** — `feat: draw gaps as faint bars beside their edge`

### Task 9: Gap handles

**Files:**

- Modify: `src/render/bar.js` (handle element), `src/input/drag.js`, `src/styles/gantt.css`
- Test: `test/input/input.dom.test.js`, `test/input/drag.test.js`

**Interfaces:**

- Consumes: the `gap` edit (Task 6), the stepping loop (Task 4c), plan 1's feel and `Bars#setDragOffset`.
- Produces: a `.handle.gap` at the waist of each gap bar (`ew-resize`, shown on hover like resize handles) with `data-side`, `data-list`, `data-ref`. A drag on it steps through the preview like a move (Task 4c) and ends in one `{ type: 'gap', … }` request; the gap's outer end stays, the bar moves with the handle (offset `{ start, end }` like a move); snapping in the gap's TimeSet when it has one.
- [ ] **Step 1: Write failing tests:** `dragEdit('gap', …)` builds the edit; DOM: dragging the handle 2 columns away sends one `gap` request with `gap` +2d and the bar moves; toward the anchor stops at zero with the cause line; a milestone gap handle works.
- [ ] **Step 2–4: Run, implement, run;** `pnpm build`.
- [ ] **Step 5: Commit** — `feat: edit gaps by dragging their handles`

### Task 10: Edge arrows

**Files:**

- Modify: `src/render/arrow.js`, `src/render/arrows.js`, `src/render/view_modes.js`, `src/core/state.js` or `src/core/limits.js` (an anchor list for render), `src/styles/gantt.css`
- Test: `test/render/arrow.test.js` (create), `test/render/chart.dom.test.js`

**Interfaces:**

- Produces: `Core#anchorLimits() → { id, planned, edge, list, limit }[]` (every anchor limit, inner PlannedSlot edges included). `arrows: 'edges'` draws one arrow per anchor limit: from the anchored edge to the limited edge (or the outer end of its gap bar) for `earliest`, the other way for `latest`; it leaves and enters horizontally with small curves (`arrow_curve`), using today's routing including the loop when the target lies left of the source; `.arrow.latest` is dashed; smaller arrowheads (size the builder's); a `<title>` hover text from `describeLimit` with entry names (`Content starts at least 1d after end of Design.`). `'entries'` keeps today's arrows. Group limits keep their arrows in both modes. Arrows read shown shapes, so they glide (plan 1).
- [ ] **Step 1: Write failing tests:** pure path: endpoints for end→start, start→start, latest; horizontal first and last segments (path starts with `M x y H`, ends with `H` before the head); loop when target left; DOM: `'edges'` draws one path per anchor limit with `data-from`/`data-to` and class `latest` for latest anchors; `'entries'` matches today's count; hover text.
- [ ] **Step 2–4: Run, implement, run;** `pnpm build`.
- [ ] **Step 5: Commit** — `feat: draw arrows from edge to edge`

### Task 11: Demo and docs

**Files:**

- Modify: `index.html`, `README.md`, `doc/dev/architecture.md`, `doc/dev/decisions.md`

- [ ] **Step 1:** Demo: the existing charts show gaps, both slack lines and edge arrows; the "Limits, slack and late" text describes slack on both sides; one chart's switches (from plan 1) gain `arrows` and `move_writes`.
- [ ] **Step 2:** `architecture.md`: Terms (placement, earliest allowed start / latest allowed end, slack before/after as an estimate, critical, cause of a drag stop, refusal, gap bar, slack line), `allowedEdgesOf`, `slackOf`, `Core#preview`'s refusal and the stepping, the Scheduler step names, gaps and slack drawing, edge arrows, the `gap` edit, `move_writes`, problems `outside-slack` (replacing `before-anchor`), `unknown-anchor`, `unusable-placement`; replace "makes room" in the Bars section. README: `placement`, `arrows`, `move_writes`.
- [ ] **Step 3:** `decisions.md`: gaps are the user's and drags use slack; drops write a placement, not a limit (pulled from project 3); drags stop by stepping the Scheduler, not by precomputed slack (rejected: exact slack, bisection, checking all steps per pointer move, incremental scheduling for now); displayed slack is an estimate without guarantee (amends "Slack is `earlier` and `later`" and the clamp ruling); drags add no limit, with the accepted consequences; gap bars attached to the bar; slack drawn on both sides and never by arrows; edge arrows as an option with `edges` default.
- [ ] **Step 4:** `pnpm test`, `pnpm lint`, `pnpm prettier-check`, `pnpm build` green.
- [ ] **Step 5: Commit** — `doc: describe placement, usable slack, gaps and edge arrows`
