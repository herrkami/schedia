# Limit Editing Implementation Plan

**Goal:** Edit limits in the chart: mod-drag bar handles to write times, arrow terminals to wire dependencies and change offsets, with per-chart `effort_fit` and `conflicts` options.

**Architecture:** Phases 1–2 (done) were built end to end. The rest goes by layer: phase 3 makes all remaining core edits and options, test-first, with no render or input work besides deleting what they remove; phase 4 then builds the drawing and the gestures once, for offsets, wiring and dropped dependencies together. Executed inline.

Terms of this plan: four **phases**, each ending in a **checkpoint** where the user checks the work; a phase holds **tasks**, a task holds **steps**.

**Tech Stack:** vanilla ES modules, SVG, Temporal (`temporal-polyfill`), Vitest, `pnpm look`.

**Spec:** [doc/dev/specs/2026-12-08-limit-editing-design.md](../specs/2026-12-08-limit-editing-design.md)

## Global Constraints

- Branch `limit-editing` off the current HEAD, after the pending doc and `bounds` commits.
- Terms: **offset** (was gap; non-negative, side `after` / `before`), **drag shift** (was shown offset), **terminal**, **dependency** (was anchor: a limit relative to another entry's edge, drawn as one arrow), **anchor** (now only the point: the edge a dependency hangs from, `ref`; "anchored edge" keeps its meaning), **tail** (the anchor), **head** (the limited edge). Edits `depend`, `undepend`, `rewire` (my call). "gap" stays only for a break between ScheduledSlots (`progress.js`, `drag.js` "gaps left out", the Planner's resize comment).
- Limit modifier: Shift (`event.shiftKey` at press).
- Options, each defaulting to the first value: `effort_fit: 'flag' | 'fit'`, `conflicts: 'resolve' | 'flag'`.
- No aliases for renamed names, fields or codes (backward compatibility not required).
- Core code test-first; render and input checked with `pnpm look` (`--drags --chart ID` for changed charts) and by the user; no new render/input tests.
- Commits: `<type>: <subject>`, imperative, lowercase, no period; no Claude attribution line. `pnpm test:all`, `pnpm lint`, `pnpm prettier-check` before the commit that ends a phase.
- Record new decisions in `doc/dev/decisions.md` (with reasons and rejected alternatives) in the task that makes them; keep `doc/dev/architecture.md` current in the same task.

## Review Focus

1. An entry with several PlannedSlots: `time` and `effort_fit: 'fit'` touch only the first start / last end and `planned[0].effort`; inner edges keep their limits.
2. An `at` lock written by `time`: earliest and latest stay the same limit, so `formatState` still writes `{ at }`.
3. Two dependencies to the same edge with different sides in one list: `offset`, `undepend` and `rewire` change exactly the one named by `side`.
4. An offset in a TimeSet (`offset: { duration, in }`): the side flip and `rewire` keep `offsetIn`.
5. A milestone scheduled from its end (`end.latest` only, like Delivery): `time` replaces that time instead of adding `start.earliest`.

Each has a test in the owning task below.

---

## Phase 1: Renames

### Task 1: gap → offset, anchor → dependency in core and spec

**Files:**

- Modify: `src/spec/values.js`, `src/spec/entry.js`, `src/core/limits.js`, `src/core/planner.js`, `src/core/core.js`, `src/core/windows.js`, `src/core/scheduler.js`, `src/core/refusal.js`, `src/core/derived.js`, `src/core/snap.js`, `src/core/index.js`, `src/gantt.js`
- Test: every file under `test/` that `grep -il gap` lists

**Interfaces:**

- Produces: dependency `{ ref, edge, side, offset, offsetIn }`; spec `{ after | before, offset: '1d' | { duration, in } }`; `isUsableOffset`, `shiftByOffset`; Planner edit `{ type: 'offset', id, edge, list, ref, offset }`; `Planner#offsetAt(dependencyKey, instant)`, `Core#offsetAt`; `move_writes: 'offset'` (removed in Task 6); problem code `non-exact-offset`; preview helper `withOffsetEdited`.

- [ ] **Step 1:** In the tests, rename every gap of a dependency to offset (spec field, edit type and field, `gapAt`, `non-exact-gap`, `move_writes: 'gap'`, describe titles). Leave ScheduledSlot gaps. Rename "anchor" where it means the dependency: `anchorsOf` → `dependenciesOf`, `anchorLimitsOf` → `dependencyLimitsOf`, `State#anchorPairs` → `dependencyPairs`, `State#anchorLimits` → `dependencyLimits`, `findAnchor` → `findDependency`, `outerAnchors` → `outerDependencies`, `resolveAnchor` → `resolveDependency`, `resolvedAnchors` → `resolvedDependencies`, `anchorProblems` → `dependencyProblems`, anchor key → `dependencyKey`, `unknown-anchor` → `unknown-dependency`. Keep "anchor" where it means the point (anchored edge, anchor entry; "anchored to unknown entry"). Run `pnpm test` — Expected: FAIL in spec, core and facade tests.
- [ ] **Step 2:** Rename in `src/` the same way (`gapIn` → `offsetIn`, `GAP_KEYS` → `OFFSET_KEYS`, `#setGap` → `#setOffset`, `#writeGap` → `#writeOffset`, `ANCHOR_KEYS` → `DEPENDENCY_KEYS`, `#anchorOf` → `#dependencyOf`, messages say "offset" / "dependency"). Review each `grep -n -i 'gap\|anchor'` hit by hand; no blind `sed`.
- [ ] **Step 3:** Run `pnpm test` — Expected: PASS.
- [ ] **Step 4:** Commit `refactor: rename gaps to offsets and anchors to dependencies in the core and spec`.

### Task 2: gap → offset, anchor → dependency in render, input, demo and docs

**Files:**

- Rename: `src/render/gaps.js` → `src/render/offsets.js`, `test/render/gaps.test.js` → `test/render/offsets.test.js`
- Modify: `src/render/bar.js`, `src/render/bars.js`, `src/render/slack.js`, `src/render/popup.js`, `src/render/arrow.js`, `src/input/drag.js`, `src/input/pointer.js`, `src/styles/gantt.css`, `src/styles/theme.css`, `tools/look.mjs`, `index.html`, `doc/dev/architecture.md`, `doc/dev/data_model.json`, `README.md`

**Interfaces:**

- Produces: `offsetBars`, `offsetEnds`, `offsetLabel`, `offsetHint`; classes `.offset-bar`, `.offset-bar-group`, `.offset-bars`, `.handle.offset`; `--g-offset-opacity`; `OFFSET_BAR_WAIST`, `ZERO_OFFSET_HANDLE_DISTANCE`, `OFFSET_HANDLE_SPACING`; drag type `'offset'`.

- [ ] **Step 1:** Rename as listed; `HOVER_ONLY` becomes `'.slack, .offset-bar-group'`; look.mjs messages say "offset bar".
- [ ] **Step 2:** Render and input names meaning the dependency follow (`anchorKey` in drag.js → `dependencyKey`, hover texts). architecture.md Terms: **dependency** replaces **anchor** as the limit relative to another edge, **anchor** becomes the point (the anchored edge), **offset** replaces **gap** and **gap bar** (offset bar). decisions.md new section "### Dependency and offset, not anchor and gap" (why: "anchor" drifted from the point to the connection and meant both; an inward gap is a confusing name for an offset of a dependency; signed offsets stay rejected; why "dependency": the common name for it in Gantt charts, and `latest … before` reads as one too ("A's end depends on B's start"); rejected: keeping both names, "relation" (reads as a related topic, not as something that sets the timing), "link" (taken by the cause link)). data_model.json uses `offset`. Update the memory notes on project terms.
- [ ] **Step 3:** Run `pnpm test`, `pnpm lint`, `pnpm build`, `pnpm look` — Expected: PASS; screenshots unchanged.
- [ ] **Step 4:** Commit `refactor: rename gaps to offsets and anchors to dependencies in the chart and docs`.

### Task 3: shown offset → drag shift

**Files:**

- Modify: `src/render/motion.js`, `src/render/bar.js`, `src/render/bars.js`, `src/input/drag.js`, `doc/dev/architecture.md`
- Test: `test/render/motion*.test.js`, `test/input/*.test.js` as they reference the names

**Interfaces:**

- Produces: `Bar#showDragShift`, `Bar#dragShift` (getter), `Bar#clearDragShift`, `Bar#dragShiftsTo`, `Bars#setDragShift`, `SHIFT_KEYS`, `SETTLED_SHIFT_PX`; `edgeShifts`, `dragShiftPx` in drag.js.

- [ ] **Step 1:** Rename; architecture.md section "Motion and drag shifts".
- [ ] **Step 2:** Run `pnpm test:all`, `pnpm lint`, `pnpm prettier-check` — Expected: PASS.
- [ ] **Step 3:** Commit `refactor: call the shown offset a drag shift`.

**Checkpoint after phase 1:** user skims the renamed Terms and the demo (nothing should look different).

---

## Phase 2: Mod-drag on a bar handle writes a time

### Task 4: the `time` edit

**Files:**

- Modify: `src/core/planner.js`, `src/core/core.js`, `src/core/index.js`
- Test: `test/core/planner.test.js` (new `describe('Planner time edit')`), `test/core/core.test.js`

**Interfaces:**

- Consumes: `allowedEdgesOf(state, entry)` → `{ earliestAllowedStart, latestAllowedEnd }` each `{ instant, limit }`; `shiftInAvailableTime`; `isScheduledForward`.
- Produces: edit `{ type: 'time', id, edge: 'start' | 'end' | 'both', instant: Temporal.Instant }`; `Planner#setEffortFit(mode)` (`'fit'`, any other value `'flag'`), `Planner#effortFit`; `Core#setEffortFit(mode)`; the preview's Planner copies `effortFit`.

Rules (spec, "Mod-drag on a bar handle"): `start` writes into `planned[0].start.earliest`, `end` into `planned.at(-1).end.latest`. The written time replaces the fixed limit that sets that edge (`earliestAllowedStart.limit` / `latestAllowedEnd.limit` when `isFixed`), else it is appended. When the replaced time object also stands in the edge's other list (an `at` lock), it is replaced there too. A placement whose sign counts from the written edge (`+` for start, `-` for end) is cleared; `both` clears it. `both` writes `instant` as the start time and the end time `shiftInAvailableTime(state, entry, instant, totalEffort, 1)`. Groups: `invalid-edit`. `instant` is snapped like a move. Under `'fit'`, a single-edge `time` on a task also changes `planned[0].effort` by the available time the edge travels from its scheduled position (as `#resize` computes it; `non-positive-effort` below zero).

- [ ] **Step 1: Write the failing tests**

```js
describe('Planner time edit', () => {
    // A: start.earliest 2026-03-02, effort 2d (setup())
    test('start replaces the time that sets the start', () => {
        // apply { type: 'time', id: 'A', edge: 'start', instant: 2026-03-05 }
        // formatEntry(A).start → { earliest: '2026-03-05' }, effort '2d'
    });
    test('start beside a dependency that sets it appends a time', () => {
        // B: start.earliest 'A.end'; time start 2026-03-10
        // → start.earliest ['A.end', '2026-03-10']
    });
    test('end on a forward task writes end.latest and keeps the bar under flag', () => {
        // time end 2026-03-09 → end: { latest: '2026-03-09' }, effort '2d'
    });
    test('end under fit sets the effort to the span', () => {
        // setEffortFit('fit'); time end 2026-03-06 → effort '4d', end.latest '2026-03-06'
    });
    test('both writes start and end times keeping the effort', () => {
        // time both 2026-03-05 → start.earliest '2026-03-05', end.latest '2026-03-07', effort '2d'
    });
    test('an at lock stays at', () => {
        // C: start: { at: '2026-03-02' }; time start 2026-03-04 → start: { at: '2026-03-04' }
    });
    test('a milestone scheduled from its end replaces its latest time', () => {
        // M: kind milestone, end.latest '2026-03-09'; time end 2026-03-11
        // → end: { latest: '2026-03-11' }, no start limits
    });
    test('clears a placement counted from the written edge', () => {
        // A with placement '+1d'; time start → placement absent
    });
    test('only the first start and last end change on several PlannedSlots', () => {
        // planned: [{effort 1d, start.earliest 03-02}, {effort 1d, end.latest 03-20}]
        // time start 03-04 → planned[0].start.earliest 03-04, planned[1] unchanged
    });
    test('a group is invalid-edit', () => {});
});
```

Assertions as in the comments, via `formatEntry(state.entry(id), 'UTC')`.

- [ ] **Step 2:** Run `pnpm vitest run test/core/planner.test.js -t "time edit"` — Expected: FAIL "unknown edit type time".
- [ ] **Step 3:** Implement `#time(entry, { edge, instant })` in `planner.js`, the `malformation` case, `setEffortFit`, `Core#setEffortFit`, the preview copy. Add to `core.test.js`: a preview of a `time` edit carries the written limit in `entries.get(id).planned`.
- [ ] **Step 4:** Run `pnpm vitest run test/core` — Expected: PASS.
- [ ] **Step 5:** decisions.md "### The `time` edit" (the rules above, why `+`/`-` placement is cleared, why `both` keeps the effort); architecture.md Planner edits. Commit `feat: add the time edit`.

### Task 5: Shift-drag on bar handles; `effort_fit` option

**Files:**

- Modify: `src/input/drag.js`, `src/gantt.js`, `src/render/view_modes.js` (option default), `index.html` (demo text of "Limits, slack and late" mentions Shift-drag), `README.md`, `doc/dev/architecture.md`

**Interfaces:**

- Consumes: Task 4's edit and `Core#setEffortFit`.
- Produces: drag types `'time-start'`, `'time-end'`, `'time-both'` (`dragEdit` → `{ type: 'time', id, edge, instant }`); a milestone's Shift-drag uses `edge: isScheduledForward(entry) ? 'start' : 'end'`; facade option `effort_fit`.

- [ ] **Step 1:** At press, `e.shiftKey` maps `resize-left` / `resize-right` / move to the time types. Stepping as for resizes and moves; like offset drags, a time drag is not refused when the edge lands elsewhere (`edgeLanded`), only by new problems (an end time before the bar's end under `flag` stops at the bar's end). Under `flag` an end-handle drag leaves the bar in place; the preview's slack line and limit line follow the pointer.
- [ ] **Step 2:** `effort_fit` passed to `core.setEffortFit` where `move_writes` is passed today.
- [ ] **Step 3:** Run `pnpm test`, `pnpm look --drags --chart slack` — Expected: no new findings beyond the known "arrow M→B/M→C crosses the name of M". Look at the screenshots.
- [ ] **Step 4:** Commit `feat: shift-drag bar handles to write times`.

**Checkpoint after phase 2:** user tries Shift-drag on Delivery and on task edges, under both `effort_fit` values.

---

## Phase 3: Core

Test-first in `test/core/` and `test/gantt.test.js`. The demo may lag behind until phase 4; no stopgaps in render or input.

### Task 6: key dependencies by side; flip the side past zero offset; drop `move_writes`

- Dependency key `{ id, edge, list, ref: { id, edge }, side }`; `findDependency` matches `side`.
- Edit `{ type: 'offset', …key, offset }`, `offset` signed: a negative value flips `side` and stores the absolute value, keeping `offsetIn`. `Planner#offsetAt(key, instant)` returns the signed offset.
- Delete `move_writes` everywhere (`setMoveWrites`, `#writeOffset`, `limitedEdgeAt`, facade option, demo switch). The drag on offset bars stays (it is the offset drag phase 4 moves to the terminals) and passes `side`; inward offsets are drawn from task 10.
- Tests: flip at zero, `side` picks one of two dependencies to the same edge, flip keeps the TimeSet, `offsetAt` negative past the edge. Delete the `move_writes` tests.
- decisions.md: "### Offsets flip their side"; mark "`move_writes: 'gap'`" superseded.
- Commit `feat: flip an offset's side past zero`.

### Task 7: `depend`, `undepend`, `rewire`

- `dependencyTypeFor(tail, head)` in limits.js, `{ edge, instant }` each → `{ list, side }`: end→start is earliest after, start→end latest before, same edges go by position.
- Edits `depend { id, edge, ref }` (offset 0), `undepend { …key }`, `rewire { …key, to: { head, tail } }` (atomic; list and side derived again; offset and `offsetIn` kept). Reuse `#write` for `cycle` and `unknown-ref`; self-dependency is `invalid-edit`.
- Tests: the type rules; depend grants and writes; cycle; self; undepend removes only the keyed side; rewire keeps `1d` in office; a start→start rewire across the position flips earliest to latest.
- decisions.md "### Wiring edits". Commit `feat: add depend, undepend and rewire edits`.

### Task 8: the `conflicts` option

- `Core#setConflicts(mode)`: `'resolve'` (default) or `'flag'`; facade option `conflicts`.
- Under `'flag'`, own times win: a dependency that empties the window joins `droppedLimits` (`windows.js`) and gives problem `dropped-dependency { ids, limit, edge }`. An edge without own times still follows its dependencies. `refusalOf` refuses a new `dropped-dependency` like a new `late`.
- Tests: `B.start at day 2` plus `A.end → B.start`, A ends day 5: resolve moves B and marks it late; flag keeps B and drops the dependency; an edge with only the dependency follows it in both modes; a drag that adds a dropped dependency is refused.
- decisions.md "### Conflict policy flag"; update "Conflict policy A" and issues.md. Commit `feat: add the conflicts option`.

`pnpm test:all`, lint, prettier-check at the end of the phase.

---

## Phase 4: Drawing and gestures

### Task 9: mockup

One private artifact page of static SVG variants: outward, inward and zero offsets, two arrows into one edge, a dropped (red) dependency, terminals on hover, a wiring drag with its rubber-band arrow. Also time handles: at the slack line's end and at the edge. The user picks; the pick goes into the spec's Drawing section.

### Task 10: draw it

State (2026-12-08): done except the terminals; the mockup round of task 9 picked the offset drawing (spec, Drawing).

- Offsets as sections of their arrows, labelled; remove offset bars, `--g-offset-opacity`, the offset-bar checks in `tools/look.mjs`; slack lines start at the bar's edge.
- Dropped dependencies red (`--g-dropped-dependency-color`), with the problem as hover text.
- Time handles (spec, "Time handles"): with the limit modifier held, at the slack line's end, or at the edge without slack.
- Terminals: `.terminal` with `data-id`, `data-edge`, `data-list`, `data-ref`, `data-side`, `data-end` (`'head' | 'tail'`) on arrow ends, and on hover at every bar edge. `look.mjs` checks "terminal covers a handle".

### Task 11: terminal drags

- Track the limit modifier on hover; mod-drag on a time handle: `time` drag.
- Shift-press on a head terminal: `offset` drag.
- Plain press on an arrow terminal: `rewire`; dropped on empty space: `undepend`.
- Press on an edge terminal: `depend`.
- While wiring: a rubber-band arrow typed by `dependencyTypeFor` for the hovered target, the target highlighted, `core.preview` of the edit.
- Demo (`conflicts` toggle on the slack chart), README, architecture.md.
- `pnpm test:all`, lint, prettier-check, build, `pnpm look --drags --chart slack --chart entries`; look at the screenshots. Commit per task 10 and 11.

**Checkpoint:** the user checks offsets, wiring and both `conflicts` modes in the demo. Then roadmap step 8 done, spec and plan to `doc/dev/archive/`.
