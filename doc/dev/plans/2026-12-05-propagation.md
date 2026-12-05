# Step 3: references and propagation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Offsets on references, `group` and `milestone` kinds, placement as early or as late as possible, and a backward pass giving each entry a latest end and slack, shown on the chart.

**Architecture:** The spec layer parses offsets, kinds and the id rule. The Scheduler runs three phases (forward, backward, late placement) built from propagators over `state.order()`, and writes `scheduled`, `latestEnd` and `slack`. TimeSet gains `takeBefore`. The Planner handles the new kinds; the renderer draws slack lines, critical and late marks, milestones and groups.

**Tech Stack:** JavaScript (ES modules), Temporal via `temporal-polyfill`, Vitest, SVG.

**Spec:** [doc/dev/specs/2026-12-05-propagation-design.md](../specs/2026-12-05-propagation-design.md)

## Global Constraints

- Terms from the spec, exactly: bound, reference, offset, earliest start, latest end, latest start, slack, critical, propagator; and from steps 1–2: Entry, PlannedSlot, ScheduledSlot, TimeSet, Interval, availability, effort. No "hook", "float", "buffer", "deadline" as a field name, "dependency" for a bound, bare "slot", "period".
- Temporal only through `src/time/temporal_utils.js`; explicit `timeZone`.
- Layers: `time/` ← `spec/`, `core/` ← `render/`. `render/` imports only `time/` and `core/`. TimeSet knows nothing of entries.
- Problems are `{ code, message, ids }`, never thrown.
- Offsets are exact elapsed time (`1d` = 24 h); add them with `addNanoseconds(instant, durationNanoseconds(offset))`, never `Instant.add` with days.
- Entry ids: `/^[A-Za-z0-9_-]+$/`. Reference grammar `<id>[.start|.end][ (+|-) <duration>]`, whitespace required on both sides of the sign.
- `schedule()` always returns: loops only over finite lists or bounded by `SEARCH_LIMIT_YEARS = 10`; no loop until nothing changes, no recursion over references.
- `latestEnd` / `slack` never appear in the spec (`formatEntry`).
- Commits: `<type>: <subject>`, lowercase, imperative, no attribution lines. Never commit `doc/dev/brainstorming_gantt.md`, `doc/dev/data_model.json`, `doc/dev/issues.md`.
- Every task ends with `pnpm test`, `pnpm lint`, `pnpm prettier-check` green. Do not run `pnpm prettier` over files the task does not touch.

## Review Focus

1. An entry with both `from` and `until` whose `until` cannot be met: still placed from its earliest start, `late` reported, negative slack. (Task 3, Task 4)
2. An offset across a DST change in `Europe/Berlin`: `A.end + 1d` is exactly 24 h later. (Task 3)
3. A reference to a milestone (`start = end`) or to a group resolves like any entry. (Task 3)
4. An entry with two PlannedSlots referenced by a dependent: an `.end` limit applies to both PlannedSlots, a `.start` limit to the first only. (Task 4)
5. Removing an entry referenced with an offset drops that bound; a partial `update` keeps other offsets (round trip through `formatEntry`). (Task 2, Task 5)

---

### Task 1: `TimeSet.takeBefore`

**Files:**
- Modify: `src/time/time_set.js` (next to `take`)
- Test: `test/time/time_set.test.js`

**Interfaces:**
- Produces: `set.takeBefore(end: Instant, amount: Duration, limit: Instant) -> Interval[] | null`. Fills `amount` backwards from `end`, never earlier than `limit`; Intervals in ascending order, touching ones merged; `null` if it does not fit.

- [ ] **Step 1: Write failing tests** in a `describe('takeBefore')`, mirroring the existing `take` tests:
  - `always`: `takeBefore(Mon 12:00, PT8H, limit)` → `[{Mon 04:00, Mon 12:00}]`.
  - weekly Mon–Fri 09:00–17:00 UTC, end Mon 2026-12-07 11:00, `PT10H` → `[{Fri 12-04 09:00, 17:00}, {Mon 09:00, 11:00}]`.
  - end inside unavailable time (Sat) → ends at Fri 17:00.
  - `never` → `null`; limit too close → `null`.
  - far from the epoch (year 2500) works; BigInt precision: result of `takeBefore(e, d)` then `take(result[0].start, d)` ends at `e` for an `always` set.
- [ ] **Step 2: Run** `pnpm vitest run test/time/time_set.test.js` — FAIL (`takeBefore` is not a function).
- [ ] **Step 3: Implement** like `take`: chunks doubling from `FIRST_CHUNK_HOURS`, walking `intervals(chunkStart, cursor)` from the last Interval backwards, cutting the first used Interval with `addNanoseconds(interval.end, -used)`; prepend, merge touching.
- [ ] **Step 4: Run** the test file — PASS; then `pnpm test`.
- [ ] **Step 5: Commit** `feat: add takeBefore to fill time backwards`.

### Task 2: Spec: ids, offsets, kinds

**Files:**
- Modify: `src/spec/values.js` (`parseBound`, `formatBound`), `src/spec/entry.js`, `src/core/planner.js` (effort check in `#write`)
- Test: `test/spec/values.test.js`, `test/spec/entry.test.js`, `test/core/planner.test.js`

**Interfaces:**
- Produces: reference bound `{ ref: string, at: 'start'|'end', offset?: Temporal.Duration }`; `offset` absent means zero (existing hand-built bounds stay valid). `parseBound` sets `offset` only when the string has one.
- Produces: `entry.kind ∈ 'task' | 'group' | 'milestone'`. Groups and milestones have exactly one PlannedSlot with `effort` = `new Temporal.Duration()` (zero).
- Produces: problem code `missing-bound` (replaces `missing-start` at parse).

- [ ] **Step 1: Write failing tests.**
  - values: `parseBound('A.end + 2d')` → `{ref:'A', at:'end', offset: P2D}`; `'A - 1d'` → `{ref:'A', at:'end', offset: -P1D}`; `'A-2d'` → `{ref:'A-2d', at:'end'}` (no offset); `'A.start+2d'` → `{ref:'A.start+2d'…}` is rejected later as an invalid id, not an offset; `'A.end + 1mo'` → `null`; `'A.end + x'` → `null`. `formatBound` writes `A.end + 2d`, `A.end - 1d`, omits a zero offset; parse ∘ format round trip.
  - entry: ids `'Task 0'`, `'a.b'`, `'a+b'` → `invalid-spec`; `'task-0'`, `'uuid_1-2'` accepted; a reference whose id fails the id rule → `invalid-spec`.
  - entry: `{id:'C', effort:'3h', until:'M.start'}` parses (no `from`); `{id:'X', effort:'1h'}` → `missing-bound`; `{kind:'milestone', until:'2026-12-18'}` parses with zero effort; milestone with `effort` → `invalid-spec`; `{kind:'group', from:'A.start', until:'C.end'}` parses; group missing `until` → `missing-bound`; group with `planned` of two → `invalid-spec`; `formatEntry` of group/milestone omits `effort`; `kind: 'foo'` still `invalid-spec`.
  - planner: `add` of a group and of a milestone is granted (zero effort allowed for those kinds only); a task with zero effort is still `non-positive-effort`.
  - Review Focus 5 (spec half): `formatEntry` → `parseEntry` round trip keeps `A.end - 1d`.
- [ ] **Step 2: Run** the three test files — FAIL.
- [ ] **Step 3: Implement.** `parseBound`: split on `/^(\S+)\s+([+-])\s+(\S.*)$/`; the right side via `tryParseDuration`, rejected unless `isExactDuration`; negate for `-`. Validate reference ids and entry ids against `/^[A-Za-z0-9_-]+$/` in `entry.js` (`invalid-spec`, message naming the field). Kind rules as in the spec's Spec section.
- [ ] **Step 4: Run** — PASS; `pnpm test` (scheduler tests using `missing-start` may need the Task 3 rename; if a scheduler test asserts `missing-start` from parsing, update it to `missing-bound`).
- [ ] **Step 5: Commit** `feat: parse offsets, group and milestone kinds and restrict ids`.

### Task 3: Scheduler forward phase: offsets, kinds, late placement

**Files:**
- Create: `src/core/propagators.js`
- Modify: `src/core/scheduler.js`
- Test: `test/core/scheduler.test.js`

**Interfaces:**
- Consumes: `takeBefore` (Task 1), bound `offset` and kinds (Task 2).
- Produces in `propagators.js` (pure, no State mutation):
  - `resolveReference(target: Entry, bound) -> Instant | undefined` — `scheduledStart/End(target)` plus offset via `addNanoseconds`.
  - `earliestStart(bounds: (Instant|undefined)[]) -> Instant | undefined` (latest usable), `earliestOf(instants) -> Instant | undefined`.
- Produces in the Scheduler run: per PlannedSlot `timing = { earliestStart, ownLatestEnd }` in a `Map` keyed by PlannedSlot id; `ownLatestEnd` = earliest of fixed and resolved `until` bounds.
- Problem codes: `missing-bound` (replaces the Scheduler's `missing-start`), `empty-group`; `late`, `no-available-time`, `non-positive-effort` (tasks only), `non-exact-effort`, `unknown-ref`, `cycle` unchanged.

- [ ] **Step 1: Write failing tests.**
  - offsets: B `from: A.end + 2d` starts 48 h after A's end; `A.end - 1d` works; Review Focus 2: in `Europe/Berlin`, A ends 2026-03-28T12:00 local, B `from: A.end + 1d` starts at 2026-03-29T13:00 local (24 h, across the spring change).
  - ALAP: C `until: day('12-18')`, effort `PT3H` → one ScheduledSlot ending 12-18T00:00; with weekly availability ending inside a weekend → ends at the previous Friday's availability end.
  - milestone: `from: A.end` → `start = end = A's end`; only `until: day('12-18')` → at 12-18; Review Focus 3: D `from: M.end` and D `from: M.start` both start at M's instant.
  - group: P `from: A.start, until: C.end` → one ScheduledSlot `[A.start, C.end]` ignoring a weekend in availability; P where C ends before A starts → `empty-group`, nothing placed; D `from: P.end` starts at C's end.
  - `missing-bound`: B `from: X.end` with unknown X and `until: day('12-18')` → `unknown-ref` and `missing-bound`, B not placed (no fallback to late placement).
  - Review Focus 1: B `from: day('12-10')`, `until: day('12-10T04:00')`, effort `PT8H` → placed from 12-10, `late` reported.
  - existing tests stay green (cycle, push later / move back, `late`).
- [ ] **Step 2: Run** `pnpm vitest run test/core/scheduler.test.js` — FAIL.
- [ ] **Step 3: Implement** phase 1 in `schedule(state)`: per entry in `order` (then cyclic members and blocked, as today), per PlannedSlot resolve bounds through `resolveReference`, compute `timing`, place by kind (spec, Scheduling rules). Task without `from`: `availability.takeBefore(ownLatestEnd, effort, add(ownLatestEnd, -SEARCH_LIMIT_YEARS, 'year', tz))`. Keep the placement code in one function `placePlanned(entry, planned, timing, latestEnd)` so Task 4's phase 3 calls it again with the full latest end.
- [ ] **Step 4: Run** — PASS; `pnpm test`.
- [ ] **Step 5: Commit** `feat: place by kind with offsets and as late as possible`.

### Task 4: Backward phase, slack, late placement, termination

**Files:**
- Modify: `src/core/propagators.js`, `src/core/scheduler.js`, `src/spec/entry.js` (initialize `latestEnd: null`, `slack: null`)
- Test: `test/core/scheduler.test.js`, Create: `test/core/termination.test.js`

**Interfaces:**
- Produces on each entry (written only by the Scheduler): `latestEnd: Instant | null` (latest end of its last PlannedSlot), `slack: Duration | null` (minimum over its PlannedSlots; `null` for groups, cyclic members, entries without `from`, and when no latest end exists).
- Produces in `propagators.js`: `limitFromDependent(target, planned, dependentLatestStart, bound, availability) -> Instant` (spec Propagation rule 2: `.end` → `t`; `.start` → end of `availability.take(t, effort)`, `t` for zero effort), `slackBetween(earliestStart, latestStart, availability, kind) -> Duration` (negative when reversed; elapsed time for milestones).
- `schedule()` returns `changed` including entries whose `latestEnd` or `slack` changed.

- [ ] **Step 1: Write failing tests.**
  - slack with `always`: A `from: day('12-01')`, `PT1D`, `until: day('12-05')` → `latestEnd` 12-05, `slack` P3D.
  - slack through availability: weekly Mon–Fri, A from Fri 09:00, `PT8H`, until next Tue 17:00 → slack `PT16H` (Mon and Tue only).
  - inherited: A `from: day('12-01')`, `PT1D`; B `from: A.end`, `PT1D`, `until: day('12-02')` → B slack `-P1D`, A slack `-P1D` (both critical), only B gets `late`.
  - Review Focus 4: X with two PlannedSlots; D `from: X.end` with a fixed `until` → both PlannedSlots of X get that limit; D `from: X.start` → only X's first.
  - `until` reference never moves its target: D `until: X.start` with D late → X unchanged, D negative slack.
  - phase 3: C `until: M.start` (no `from`), M milestone `until: day('12-18')`, D `from: C.end`, `PT1D`, `until: day('12-16')` → C ends 12-15, D at `[12-15, 12-16]`; C `slack` `null`.
  - group pass-through: A, C tasks; P `from: A.start, until: C.end`; D `from: P.end`, `PT1D`, `until: X` tight → C's `latestEnd` limited, A unaffected by P's `from`; C not critical when D has room.
  - the spec's A/B/C/M/P example end to end (values from the spec's Spec section, A `from: '2026-12-07'`, `PT14H`).
  - cyclic members: `latestEnd` and `slack` `null`.
  - `changed`: rescheduling with only a dependent's `until` changed lists the referenced entry (its slack changed).
  - termination (`test/core/termination.test.js`): seeded PRNG (e.g. mulberry32, fixed seed), 300 States of 1–8 entries, random kind, random `from`/`until` of fixed instants and references (known, unknown, self, cyclic) with random offsets (−3d…+3d), availability from {`always`, `never`, weekly one minute on Saturdays, a single short Interval}; assert `schedule()` returns `{ changed, problems }` without throwing; test timeout 30 s.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** phases 2 and 3 as in the spec's Propagation section. Phase 2 iterates `order` reversed (cyclic members skipped). Group pass-through passes only the earliest of its fixed `until` and its dependents' limits (spec). Phase 3 calls `placePlanned` again in `order` for every entry, entries without `from` with their full latest end, others from re-resolved `from` bounds; `until` uses the phase-1 `ownLatestEnd` (not re-resolved). Problems (`late`, `missing-bound`, …) are collected from phase 3 only, so none is reported twice. Then compute `slack` and `latestEnd`.
- [ ] **Step 4: Run** — PASS; `pnpm test`.
- [ ] **Step 5: Commit** `feat: propagate latest ends backwards and compute slack`.

### Task 5: Planner: kinds and offsets

**Files:**
- Modify: `src/core/planner.js`
- Test: `test/core/planner.test.js`

**Interfaces:**
- Consumes: kinds (Task 2), `resolveReference` (Task 3).
- Edits: `move` of an entry whose first PlannedSlot has no `from` rewrites its fixed `until` to `start + (span.end − span.start)` (elapsed), adding one if none (helper `withFixedUntil`, mirror of `withFixedFrom`). Milestone `move` rewrites `from` if it has one, else `until`, to the snapped start. Milestone `resize`, group `move`/`resize` → `invalid-edit`.

- [ ] **Step 1: Write failing tests.**
  - move of C (only `until`) by +2d → its fixed `until` is 2 days later, still no `from`.
  - move of a milestone with only `until` → `until` = snapped start; with `from: A.end` and a start after A's end → fixed `from` added.
  - milestone `resize` → `invalid-edit`; group `move` and `resize` → `invalid-edit`.
  - `before-reference` with offset: B `from: A.end + 1d`, move B to A's end + 12h → rejected; to + 1d → granted.
  - Review Focus 5 (core half): `remove` of A drops B's `A.end + 2d` bound and keeps B's other bounds.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement**; `#reposition` resolves references with `resolveReference`.
- [ ] **Step 4: Run** — PASS; `pnpm test`.
- [ ] **Step 5: Commit** `feat: move and resize by kind and compare offsets in the planner`.

### Task 6: Renderer: slack line, critical, late marker, milestone, group

**Files:**
- Create: `src/render/slack.js`
- Modify: `src/render/bar.js`, `src/render/bars.js`, `src/styles/gantt.css`, `src/styles/theme.css`
- Test: Create `test/render/slack.test.js`; modify `test/render/bars.test.js`

**Interfaces:**
- Consumes: `entry.latestEnd`, `entry.slack`, `entry.kind` (Task 4).
- Produces in `slack.js` (pure): `slackLine(entry, toX) -> { x1, x2 } | null` (from the entry's last ScheduledSlot end to `latestEnd`; `null` unless `slack` is positive and `latestEnd` after the end), `isCritical(entry) -> boolean` (`slack` not `null` and sign ≤ 0), `lateness(entry) -> Duration | null` (`slack.negated()` when negative).
- CSS classes: `slack-line`, `critical` (on `.bar-wrapper`), `late-marker`, `milestone`, `group-bar`. Theme variables `--g-critical-color`, `--g-slack-line-color`.

- [ ] **Step 1: Write failing tests** for `slackLine` (positive, zero, negative, `null` slack, `latestEnd` null), `isCritical`, `lateness`; `dragEdit` returns `null` for a group, and for a milestone `resize-left`/`resize-right`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.** Bar: slack line after the bar, `critical` class, `late-marker` text `!` after the bar with an SVG `<title>` `"<formatDuration(lateness)> late"` (`formatDuration` from `temporal_utils.js`; the renderer must not import `spec/`). Milestone: a diamond at its instant, `move` drag only, no resize or progress handles. Group: thin summary bar with end caps, no handles, not draggable. Refresh on `chart.refresh(ids)` like gaps.
- [ ] **Step 4: Run** — PASS; `pnpm test`; `pnpm build` (demo loads CSS from `dist/`).
- [ ] **Step 5: Commit** `feat: draw slack, critical and late marks, milestones and groups`.

### Task 7: Demo and docs

**Files:**
- Modify: `index.html`, `README.md`, `doc/dev/architecture.md`, `doc/dev/decisions.md`

- [ ] **Step 1: Demo.** Rename ids with spaces (`'Task 0'` → `'task-0'`, references too). Add a chart section using the spec's A/B/C/M/P example (relative to today) with weekday availability, showing the slack line, a critical entry, a late marker, the milestone diamond and the group bar.
- [ ] **Step 2: Check the demo** in a headless browser (`pnpm build`, dev server at http://localhost:5173): no console errors; elements `.slack-line`, `.critical`, `.milestone`, `.group-bar` present in the new section.
- [ ] **Step 3: Docs.** README: reference grammar with offsets, id rule, kinds, `missing-bound`, `empty-group`, slack. architecture.md: Scheduler phases and propagators, `latestEnd`/`slack`. decisions.md: mark step 3 done with a link to the spec; record (with reasons and rejected alternatives): the side decides (option b over a); offsets in elapsed time; ids restricted and blanks required around the sign; three phases and why no phase feeds an earlier one; group pass-through; no fallback to late placement on unusable `from`; remaining effort after progress moved to step 4; termination guarantee. Update the step 2 spec's non-goal note only by reference from decisions.md (specs are records, not edited).
- [ ] **Step 4: Run** `pnpm test && pnpm lint && pnpm prettier-check && pnpm build`.
- [ ] **Step 5: Commit** `doc: describe references, propagation and slack` (demo in a separate `feat: show propagation in the demo` commit).
