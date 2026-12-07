# Slack, Gaps and Arrows Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Placement instead of written dates, usable slack on both sides, gap bars with handles, edge-to-edge arrows and their hover texts.

**Architecture:** Task 1 renames the Scheduler step so "placement" is free; a dedicated naming review follows it. Tasks 2–6 change the core: the `placement` field, usable slack (`slackEnds` per entry, `slackOf` with `before`/`after`), the Planner's move, clamp, `move_writes` and the `gap` edit. Tasks 7–10 draw: slack lines on both sides, gap bars, gap handles, edge arrows. Task 11 updates the demo and docs.

**Tech Stack:** JavaScript ES modules, Temporal via `src/time/temporal_utils.js`, `TimeSet`, Vitest + happy-dom, pnpm.

**Spec:** `doc/dev/specs/2026-12-06-editing-and-visuals-design.md` (Terms, The look, Editing, Plans 2, Tests, Docs). Builds on plan 1 (`doc/dev/plans/2026-12-07-drag-feel.md`): gap-handle drags use its feel (`magnetic`, `rubber`, `Bars#setDragOffset`, `Motion`).

## Global Constraints

- Layers: `time/` ← `spec/`, `core/`; `core/` ← `render/`; `render/` ← `input/`; `gantt.js` imports all. `core` never imports `spec`, `render` or `input`; `render` never imports `spec` or `input`.
- Terms (spec, Terms section), exact:
    - **placement** (field `placement`): `'+2d'` = the scheduled start 2d after the earliest allowed start; `'-2d'` = the scheduled end 2d before the latest allowed end. Available time (elapsed time for milestones). Never a limit; gives way rather than make the bar late.
    - **earliest allowed start / latest allowed end**: from the entry's own limits, anchors resolved against the anchored entries' scheduled edges (not their windows).
    - **slack before / slack after**: how far a drag can move the bar earlier / later, with the other entries where they are scheduled (dependents pushed along as a drag pushes them), before it reaches its earliest allowed start or an edge, its own or another entry's, becomes late. The window stays computed (conflicts) but is not drawn.
    - **critical**: slack after ≤ 0. **cause** of a drag stop: what ends the slack.
    - **gap bar**, **slack line**.
    - Never "room", "leeway", "float", "holds"; "place"/"placed" only for the placement field after Task 1.
- `slackOf(state, entry) → { before, after }` (Durations or null; renamed from `earlier`/`later`).
- Options: renderer `arrows: 'edges' | 'entries'` (default `'edges'`); Planner option `move_writes: 'placement' | 'gap'` (default `'placement'`), facade option `move_writes`, passed to the Core with `Core#setMoveWrites(mode)` (like `setSnap`) and copied into the preview's Planner.
- Problem / rejection codes: `before-anchor` becomes `outside-slack`; new `unknown-anchor`; reuse `non-exact-gap` and `invalid-edit`.
- Gap edit: `{ type: 'gap', id, edge: 'start' | 'end', list: 'earliest' | 'latest', ref: '<id>.<start|end>', gap }`; the facade accepts `gap` as a spec duration (`'2d'`).
- Labels and texts (exact): slack labels `1d` on both sides (no sign); bar hover `Content has 1d slack before and 2d slack after.`; arrow hover `Content starts at least 1d after end of Design.` / `Content ends at least 1d before start of Launch.`; gap bar hover: the arrow sentence plus ` Drag its end to change the gap.`
- Commits: `<type>: <subject>`, imperative, lowercase, no trailing period, no attribution lines. Never stage `doc/dev/brainstorming_gantt.md`, `doc/dev/data_model.json`, `doc/dev/issues.md`.
- Every task ends with `pnpm test` and `pnpm lint` green; render or CSS tasks also `pnpm build`. Decisions go in `doc/dev/decisions.md` (Task 11 collects them; tasks add theirs when they settle something the spec leaves open).

## Review Focus

1. The "Limits, slack and late" demo case (Translate resized to 2d and moved 1d later): late and no slack after (Task 3).
2. A drop onto exactly the earliest allowed start writes no placement (or `+0`), and reloading the formatted spec gives the same chart (Task 2, Task 4).
3. Weekends between the earliest allowed start and the bar: `+2d` placement means 2 days of available time, and slack before shows `2d` (Task 2, Task 3).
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

### Task 3: Usable slack

**Files:**

- Create: `src/core/slack.js`, `test/core/slack.test.js`
- Modify: `src/core/scheduler.js`, `src/core/derived.js`, `src/core/index.js`, `src/render/bar.js`, `src/render/slack.js`, tests using `slackOf` (`test/core/scheduler.test.js`, `test/core/termination.test.js`, `test/render/slack.test.js`)

**Interfaces:**

- Produces:
    - `computeSlackEnds(state)` (`core/slack.js`), run by `schedule()` after all entries are scheduled; sets `entry.slackEnds = { before: { instant, cause } | null, after: { instant, cause } | null }` per task and milestone (null for groups and unscheduled entries). `before.instant`: the latest of the earliest allowed start and, for every other entry's `latest` anchor on this entry's start (`X.end latest: before this.start`), the instant that keeps X's scheduled edge in time. `after.instant`: the latest end such that no edge becomes late: the latest pass of `windows.js` (own limits, PlannedSlot sequence, dependents' `earliest` anchors pulled back through their own `after`), but with `latest` anchors resolved against the anchored entries' **scheduled** edges instead of their windows. Reuse the window passes with a resolver parameter rather than copying them. `cause` as window causes (`{ limit }` or `{ id, edge }`), plus `instant`.
    - `slackOf(state, entry) → { before, after }`: available time (elapsed for milestones) from `slackEnds.before.instant` to the scheduled start and from the scheduled end to `slackEnds.after.instant`; null for a missing side. Critical: `after` ≤ 0.
    - Render callers switch to `before` / `after` (no drawing change yet).
- [ ] **Step 1: Write failing tests:**
    - The demo case: A `start.earliest: 2026-12-07`, effort 2d; C after A, `end.latest: M.start`, 5d; D `start.earliest: ['A.end', '2026-12-10']`, `end.latest: '2d after A.end'`, effort 2d; M milestone `end.latest: 2026-12-20`. D: `slackOf(D).after` ≤ 0 (today P5D), `missedLatestOf(D)` unchanged (2026-12-11).
    - A chain A → B (B after A, B `end.latest` fixed 3d after B's end): A's slack after equals B's (B pushed along).
    - A with `end.latest: 'before B.start'`, B scheduled 2d after A's end: A's slack after 2d, cause `{ limit }` of that anchor.
    - B's slack before ends at the latest of its earliest allowed start and an X with `end.latest: before B.start` (cause names X's limit).
    - Weekend between earliest allowed start and the start: slack before counts available time.
    - Groups: `slackOf` null.
- [ ] **Step 2–4: Run, implement, run.**
- [ ] **Step 5: Commit** — `feat: measure slack against the scheduled edges`

### Task 4: The move writes a placement; clamp where slack ends

**Files:**

- Modify: `src/core/planner.js`, `src/core/core.js`, `src/render/bars.js` (drag cause drawing), `src/input/drag.js` (only if the preview cause shape changes its use)
- Test: `test/core/planner.test.js`, `test/core/core.test.js`, `test/input/input.dom.test.js`

**Interfaces:**

- Consumes: `entry.slackEnds` (Task 3), `entry.placement` (Task 2).
- Produces:
    - `#move` (placement mode): an entry scheduled forward gets `placement = { sign: 1, duration: available time from its earliest allowed start to the new start }`; scheduled from its end gets `sign: -1` from the new end to its latest allowed end; zero → `null`. Limits stay. An entry with neither side (not reachable today) writes the fixed `start.earliest` date as before.
    - `Planner#clamp(edit) → { edit, cause }`: for a `move` and a `resize` start, the start is kept within `[slackEnds.before.instant, slackEnds.after.instant − scheduled span]` (snapped inside); for a resize end, the end ≤ `slackEnds.after.instant`. `cause = { instant, limit } | { instant, id, edge }` of the side that stopped it. `#reposition`'s `before-anchor` rejection becomes `outside-slack` (`<id> cannot move past where its slack ends (<describeLimit or entry edge>)`).
    - `Bars#_drawDragCause` accepts both cause shapes: label by `describeLimit` for `{ limit }`, `for <name>` for `{ id, edge }` (reuse `lateLimitLabel`), link via `lateLimitEdge`.
- [ ] **Step 1: Write failing tests:** a move of B (after A) by 2d writes `placement` `+2d` and keeps `start.earliest: ['A.end']`; formatted spec shows `placement: '+2d'`; moving back to A's end clears it; moving later than the slack after allows is clamped with a cause; an entry scheduled from its end gets `-…`; a resize end past `slackEnds.after` is clamped; `outside-slack` on an unclamped request; DOM: the drag cause label shows `for Review` for an entry-edge cause.
- [ ] **Step 2–4: Run, implement, run.**
- [ ] **Step 5: Commit** — `feat: write a placement on move and stop drags where slack ends`

### Task 5: `move_writes: 'gap'`

**Files:**

- Modify: `src/core/planner.js`, `src/core/core.js`, `src/gantt.js`, `src/render/view_modes.js`
- Test: `test/core/planner.test.js`, `test/gantt.test.js`

**Interfaces:**

- Produces: `Planner#setMoveWrites(mode)`, `Core#setMoveWrites(mode)` (also used for the preview's Planner copy), facade option `move_writes` (default `'placement'`, applied in `setupOptions` / `updateOptions`). In `'gap'` mode a move changes the gap of the own anchor that sets the earliest allowed start (latest allowed end for an entry scheduled from its end) by the moved distance, measured in its `gapIn` TimeSet or calendar time; the placement stays. Shrinking stops at zero (clamp, cause that anchor). If an own time sets it, the move writes the placement.
- [ ] **Step 1: Write failing tests:** grow `1d after A.end` to `3d` by a 2d move; shrink to zero then clamp; a gap `in: 'office'` grows by office time; an own time cause falls back to placement; an entry scheduled from its end with `1d before L.start` grows its gap when moved earlier; facade `move_writes: 'gap'` reaches the Planner (request via `gantt.core`).
- [ ] **Step 2–4: Run, implement, run.**
- [ ] **Step 5: Commit** — `feat: add move_writes to let a move rewrite the gap`

### Task 6: The `gap` edit

**Files:**

- Modify: `src/core/planner.js`, `src/gantt.js` (facade parses `gap` durations)
- Test: `test/core/planner.test.js`, `test/gantt.test.js`

**Interfaces:**

- Produces: Planner edit `{ type: 'gap', id, edge, list, ref, gap: Temporal.Duration }` on the first start / last end: writes the gap of that anchor (keeps `gapIn`); `unknown-anchor` when the edge has no such anchor, `non-exact-gap` for months or years, `invalid-edit` for a negative gap. `clamp` handles it: a gap below zero is clamped to zero with the anchor as cause. The bar follows through the scheduler (the gap sets the earliest allowed start; the placement stays).
- [ ] **Step 1: Write failing tests:** grow and shrink a gap; each error code; `in` kept; a milestone's gap; facade `gantt.core.request` via the facade's request path with `gap: '2d'`.
- [ ] **Step 2–4: Run, implement, run.**
- [ ] **Step 5: Commit** — `feat: add the gap edit`

### Task 7: Slack lines on both sides

**Files:**

- Modify: `src/render/slack.js`, `src/render/bar.js`, `src/styles/gantt.css`
- Test: `test/render/slack.test.js`, `test/render/chart.dom.test.js`

**Interfaces:**

- Produces: `slackLines(entry, slack, gapEnds, toX) → { before?: { x1, x2 }, after?: { x1, x2 } }`: each line from the outer end of the gap bar on that side (or the bar edge) to where that side's slack ends, shifted by the gap; none when that side's slack ≤ 0. `slackLabel(duration) → '1d'`. `slackHint(entry, slack) → 'Content has 1d slack before and 2d slack after.'` (a side without slack reads `0d`). `.slack.before` and `.slack.after` groups, each with line, tick, label (removed when it does not fit). Critical class from `isCritical(slack.after)`.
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
- [ ] **Step 1: Write failing tests:** geometry for both sides, a TimeSet gap over a weekend, several gaps on one edge, a milestone (both sides of the diamond), none for `before` in `earliest`; DOM: hover text `Content starts at least 1d after end of Design. Drag its end to change the gap.`
- [ ] **Step 2–4: Run, implement, run;** `pnpm build`.
- [ ] **Step 5: Commit** — `feat: draw gaps as faint bars beside their edge`

### Task 9: Gap handles

**Files:**

- Modify: `src/render/bar.js` (handle element), `src/input/drag.js`, `src/styles/gantt.css`
- Test: `test/input/input.dom.test.js`, `test/input/drag.test.js`

**Interfaces:**

- Consumes: the `gap` edit (Task 6), plan 1's feel and `Bars#setDragOffset`.
- Produces: a `.handle.gap` at the waist of each gap bar (`ew-resize`, shown on hover like resize handles) with `data-side`, `data-list`, `data-ref`. A drag on it sends previews and one `{ type: 'gap', … }` request; the gap's outer end stays, the bar moves with the handle (offset `{ start, end }` like a move); snapping in the gap's TimeSet when it has one.
- [ ] **Step 1: Write failing tests:** `dragEdit('gap', …)` builds the edit; DOM: dragging the handle 2 columns away sends one `gap` request with `gap` +2d and the bar moves; toward the anchor clamps at zero with the cause line; a milestone gap handle works.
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
- [ ] **Step 2:** `architecture.md`: Terms (placement, earliest allowed start / latest allowed end, slack before/after as usable slack, critical, cause of a drag stop, gap bar, slack line), `slackEnds` and `slackOf`, the Scheduler step names, gaps and slack drawing, edge arrows, the `gap` edit, `move_writes`, problems `outside-slack` (replacing `before-anchor`), `unknown-anchor`, `unusable-placement`; replace "makes room" in the Bars section. README: `placement`, `arrows`, `move_writes`.
- [ ] **Step 3:** `decisions.md`: gaps are the user's and drags use slack; drops write a placement, not a limit (pulled from project 3); slack is the usable slack, against scheduled edges, and critical follows it (amends "Slack is `earlier` and `later`" and the clamp ruling); gap bars attached to the bar; slack drawn on both sides and never by arrows; edge arrows as an option with `edges` default.
- [ ] **Step 4:** `pnpm test`, `pnpm lint`, `pnpm prettier-check`, `pnpm build` green.
- [ ] **Step 5: Commit** — `doc: describe placement, usable slack, gaps and edge arrows`
