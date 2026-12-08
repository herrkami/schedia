# Limit Editing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Edit limits in the chart: mod-drag bar handles to write times, arrow terminals to wire dependencies and change offsets, with per-chart `effort_fit` and `conflicts` options.

**Architecture:** Five gestures built one at a time, end to end (spec, approach B). Each phase adds its Planner edit (test-first, `src/core/planner.js`), its facade parsing (`src/gantt.js`) and its input/render code; the user checks the demo at the checkpoint ending each phase, and later phases are refined with what the checkpoint taught before they start.

Terms of this plan: five **phases**, each ending in a **checkpoint** where the user checks the work; a phase holds **tasks**, a task holds **steps**.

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

## Phase 3: Offsets on arrows

### Task 6: the `offset` edit with sides; drop `move_writes`

**Files:**

- Modify: `src/core/planner.js`, `src/core/limits.js`, `src/core/core.js`, `src/gantt.js`, `src/render/view_modes.js`
- Test: `test/core/planner.test.js`, `test/core/limits.test.js`, `test/core/core.test.js`, `test/gantt.test.js`

**Interfaces:**

- Produces: dependency key `{ id, edge, list, ref: { id, edge }, side }`; `findDependency(entry, key)` matches `side`; edit `{ type: 'offset', …key, offset }` with a signed `offset`: negative flips `side` and stores its absolute value; `Planner#offsetAt(key, instant)` returns the signed offset (no longer refused below zero). Removed: `Planner#setMoveWrites`, `moveWrites`, `#writeOffset`, `limitedEdgeAt`, `Core#setMoveWrites`, option `move_writes`.

- [ ] **Step 1: Write the failing tests**

```js
describe('Planner offset edit', () => {
    test('a negative offset flips after to before', () => {
        // B.start earliest { after: 'A.end', offset: '1d' }; offset -2d
        // → { before: 'A.end', offset: '2d' }
    });
    test('the side names one of two dependencies to the same edge', () => {
        // B.start earliest ['1d after A.end', '1d before A.end']; key side 'before', offset 3d
        // → ['1d after A.end', '3d before A.end']
    });
    test('a flip keeps the TimeSet', () => {
        // offset { duration: '1d', in: 'office' } after → -1d → before, in office
    });
    test('offsetAt is negative past the edge', () => {});
});
```

Delete `describe("with move_writes 'offset'")` and the `move_writes` facade tests.

- [ ] **Step 2:** Run — Expected: FAIL.
- [ ] **Step 3:** Implement; decisions.md: "### Offsets flip their side" and mark "`move_writes: 'gap'`" superseded (why: a Shift-drag on the bar writes times, offsets belong to arrows).
- [ ] **Step 4:** Run `pnpm vitest run test/core test/gantt.test.js` — Expected: PASS. Commit `feat: flip an offset's side past zero`.

### Task 7: mockups of offsets on arrows and terminals

- [ ] **Step 1:** Draw 2–3 variants as static SVG in one HTML page (outward offset, inward offset, zero offset, two arrows into one edge, terminal on hover), publish as a private artifact, and ask the user to pick. Record the pick in the spec's Drawing section.

### Task 8: draw offsets on arrows; terminals; Shift-drag changes the offset

**Files:**

- Modify: `src/render/arrow.js` (`EdgeArrow`), `src/render/arrows.js`, `src/render/offsets.js` (geometry for the arrow's offset section, inward and outward), `src/render/bar.js` (remove offset bars and handles), `src/render/slack.js` (lines start at the bar's edge), `src/input/drag.js`, `src/styles/gantt.css`, `tools/look.mjs` (drop the offset-bar checks, add "terminal covers a handle"), `doc/dev/architecture.md`

**Interfaces:**

- Consumes: Task 6's key and edit; the picked mockup.
- Produces: `.terminal` elements with `data-id`, `data-edge`, `data-list`, `data-ref`, `data-side`, `data-end` (`'head' | 'tail'`); drag type `'offset'` starts from a head terminal with Shift.

- [ ] **Step 1:** Implement the picked look; remove offset bars, their handles and `--g-offset-opacity`.
- [ ] **Step 2:** Shift-press on a head terminal starts the offset drag (the former gap-drag path, key with `side`).
- [ ] **Step 3:** Run `pnpm test`, `pnpm look --drags --chart slack --chart entries` — Expected: no new findings. Look at the screenshots.
- [ ] **Step 4:** Commit `feat: draw offsets on their arrows`.

**Checkpoint after phase 3:** user checks the look and the offset drag, outward and inward.

---

## Phase 4: Wiring

### Task 9: `depend`, `undepend`, `rewire` and the dependency type

**Files:**

- Modify: `src/core/limits.js`, `src/core/planner.js`, `src/core/core.js`, `src/gantt.js`
- Test: `test/core/limits.test.js`, `test/core/planner.test.js`

**Interfaces:**

- Produces: `dependencyTypeFor(tail, head)` in limits.js, `tail` / `head` `{ edge: 'start' | 'end', instant }` → `{ list, side }`; edits `{ type: 'depend', id, edge, ref: { id, edge } }` (list and side from `dependencyTypeFor`, offset 0), `{ type: 'undepend', …key }`, `{ type: 'rewire', …key, to: { head: { id, edge }, tail: { id, edge } } }` (atomic, list and side derived again, offset and `offsetIn` kept).

- [ ] **Step 1: Write the failing tests**

```js
test('end to start is earliest after', () => {
    expect(
        dependencyTypeFor(
            { edge: 'end', instant: d5 },
            { edge: 'start', instant: d2 },
        ),
    ).toEqual({ list: 'earliest', side: 'after' });
});
test('start to end is latest before', () => {
    /* any instants → { latest, before } */
});
test('start to start goes by position', () => {
    // head later → { earliest, after }; head earlier → { latest, before }
});
// planner: depend B.start ← A.end grants and writes start.earliest 'A.end';
// depend that closes an earliest cycle → 'cycle'; self depend → invalid-edit;
// undepend removes only the keyed dependency (two sides to the same edge);
// rewire to another head moves the dependency and keeps '1d' in office;
// rewire start→start that changes position flips earliest to latest.
```

- [ ] **Step 2:** Run — Expected: FAIL. **Step 3:** Implement (reuse `#write` for the cycle and unknown-ref checks). **Step 4:** Run `pnpm vitest run test/core` — PASS. decisions.md "### Wiring edits". Commit `feat: add depend, undepend and rewire edits`.

### Task 10: drag terminals to create, rewire and delete

**Files:**

- Modify: `src/input/drag.js`, `src/input/pointer.js`, `src/render/arrows.js`, `src/render/bars.js`, `src/styles/gantt.css`, `index.html`, `README.md`, `doc/dev/architecture.md`

**Interfaces:**

- Consumes: Task 9's edits and `dependencyTypeFor`; `.terminal` from Task 8.
- Produces: edge terminals on hover at every bar edge (a milestone's one); drag types `'depend'` (from an edge terminal), `'rewire'` (plain press on a head or tail terminal).

- [ ] **Step 1:** While dragging: a rubber-band arrow from the grabbed terminal to the pointer, drawn with the type `dependencyTypeFor` gives for the hovered target; the target terminal highlighted; `core.preview` of the edit for the hovered target. Drop on a terminal requests the edit; drop on empty space requests `undepend` (rewire) or nothing (depend).
- [ ] **Step 2:** Run `pnpm test`, `pnpm look --drags --chart slack --chart entries`. Look at the screenshots.
- [ ] **Step 3:** Commit `feat: wire dependencies by dragging terminals`.

**Checkpoint after phase 4:** user wires, rewires and deletes arrows in the demo.

---

## Phase 5: The `conflicts` option

### Task 11: `conflicts: 'flag'` in the Scheduler

**Files:**

- Modify: `src/core/windows.js`, `src/core/scheduler.js`, `src/core/state.js` or `src/core/core.js` (where the option lives, see Step 3), `src/core/derived.js`
- Test: `test/core/windows.test.js`, `test/core/scheduler.test.js`

**Interfaces:**

- Produces: `Core#setConflicts(mode)` (`'flag'`, any other value `'resolve'`); problem `{ code: 'dropped-dependency', message, ids, limit, edge }` for each dependency that gave way; `droppedLimits` (already returned by `windows`) exposed per entry so render can draw those arrows red.

- [ ] **Step 1: Write the failing tests**

```js
// B.start { at: day 2 }, A ends day 5, B.start earliest also 'A.end'
test('resolve moves B after A and marks it late', () => {
    /* today's result */
});
test('flag keeps B at its own time and drops the dependency', () => {
    // B scheduled from day 2; problem dropped-dependency naming A.end; no late on B
});
test('flag still follows dependencies on an edge without own times', () => {
    // C.start earliest 'A.end' only → C after A in both modes
});
```

- [ ] **Step 2:** Run — Expected: FAIL.
- [ ] **Step 3:** Find where an earliest dependency against an own `latest`/`at` time empties the window (`windows.js`, `latestPass` / conflict cycles, or the window bounds); under `'flag'` add those dependencies to `droppedLimits` instead of the cycle's `latest` dependencies, and rerun the pass as the existing loop does. Keep the mode on `State` if `schedule(state)` needs it (it is called without options), else pass it. Record the finding and the choice in decisions.md "### Conflict policy flag" and update "Conflict policy A" and issues.md (the open issue is resolved).
- [ ] **Step 4:** Run `pnpm test:all` — PASS. Commit `feat: add the conflicts option`.

### Task 12: option, red arrows, demo

**Files:**

- Modify: `src/gantt.js`, `src/render/view_modes.js`, `src/render/arrow.js`, `src/styles/gantt.css`, `src/styles/theme.css` (`--g-dropped-dependency-color`), `index.html` (a chart or a toggle showing both modes), `README.md`, `doc/dev/architecture.md`

- [ ] **Step 1:** Facade option `conflicts`; arrows of dropped dependencies get class `dropped` and the hover text of the problem.
- [ ] **Step 2:** Run `pnpm test:all`, `pnpm lint`, `pnpm prettier-check`, `pnpm build`, `pnpm look --drags`. Look at the screenshots.
- [ ] **Step 3:** Commit `feat: draw dependencies that give way under conflicts flag`.

**Checkpoint after phase 5:** user checks both modes. Then: roadmap step 8 marked done, the spec and this plan moved to `doc/dev/archive/`, branch finished with superpowers:finishing-a-development-branch.
