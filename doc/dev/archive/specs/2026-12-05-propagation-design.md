# Step 3: references and propagation

Status: design, 2026-12-05. Third of four steps in the open proposal *entries with planned/scheduled slots, time sets and contexts* ([decisions.md](../../decisions.md)). Builds on [step 1](2026-12-04-core-split-design.md) and [step 2](2026-12-05-time-sets-design.md); their Terms still hold.

## Terms

Added to the Terms of steps 1 and 2. Use these names exactly; no synonyms ("hook", "float", "buffer", "deadline" as a field name, "dependency" for a bound) in code, docs or messages.

| Term | Meaning |
| --- | --- |
| **bound** | One item of a PlannedSlot's `from` or `until`: a fixed instant or a reference. |
| **reference** | A bound pointing to another entry's `start` or `end`, plus an optional offset: `{ ref, at, offset }`. |
| **offset** | An exact Duration added to a reference, possibly negative. Elapsed time, not available time: `+ 2d` is 48 h even across a weekend. |
| **earliest start** | The earliest instant a PlannedSlot may start: the latest of its resolved `from` bounds. |
| **latest end** | The latest instant a PlannedSlot may end: the earliest of its own fixed and resolved `until` bounds and the limits its dependents impose (Propagation). |
| **latest start** | Where a PlannedSlot starts if its effort is placed backwards through availability to end at its latest end. |
| **slack** | The available time between earliest start and latest start; negative when the latest start is before the earliest. Unbounded (`null`) when either end is open. |
| **critical** | An entry whose slack is zero or negative. |
| **propagator** | A function narrowing one PlannedSlot's earliest start or latest end from one rule, given the current values of the others. |

## Intent

Step 1's Scheduler is a forward pass: `from` places, `until` only reports `late`. The proposal's Scheduler pipeline begins with exact propagation: for every entry, when it can start, when it must start, how much slack it has, which entries are critical, and which rules contradict, before any policy (step 4) chooses among valid orders. Step 3 adds that propagation without capacity, plus the entry kinds and reference offsets the propagation needs.

The user's question this answers: "where can this move, and what pushes the delivery late?"

## Goals

- Offsets on references: `'A.end + 2d'`, `'M.start - 1d'`.
- `from` is always the earliest start, `until` always the latest end, whether fixed or a reference. An entry with a `from` is placed as early as possible; an entry with only an `until` is placed as late as possible.
- `kind: group` and `kind: milestone`.
- A backward pass computing latest end, latest start and slack per PlannedSlot, through availability.
- The renderer shows slack as a line after each bar, marks critical entries and shows negative slack.
- The Scheduler is built from propagators, so a fixpoint loop (approach C) can replace the two passes later without rewriting the rules.

## Non-goals

- Capacity, contexts, policies, competing placement (step 4). Entries still may overlap; propagation is exact only under that assumption.
- Cyclic references: still rejected by the Planner and reported by the Scheduler. Equality rules ("start together") need them and come with approach C.
- `offset: 'auto'` (deferred in the proposal).
- Placing only the remaining effort after progress, `status`, `prefer`, `minPiece`: step 4, which brings "now", status and preferences together. This moves the step 2 note "the Scheduler placing only the remaining effort after progress (step 3)" to step 4.
- A dependent pushing its target: an `until` reference never moves the entry it points to (see Propagation).
- Offsets counted in available time (`wd`).

## Anti-goals

- Treating a bound differently by whether it is fixed or a reference (the rejected option a).
- Fixed-length edges (a Simple Temporal Network over durations): wrong once availability has gaps.
- Slack or criticality stored in `planned` or exported in the spec: they are Scheduler output, recomputed every run.
- Pixel or display values in the core.

## Constraints

As in steps 1 and 2: Temporal only through `src/time/temporal_utils.js`; layers `time/` ← `spec/`, `core/` ← `render/`; problems `{ code, message, ids }`, never thrown; the library stays agnostic of any host application.

**Termination.** `schedule()` always returns. Every loop runs over a finite list (entries in reference order, PlannedSlots) or is bounded by the search limit (`take`, `takeBefore`); there is no loop "until nothing changes" and no recursion over references. No phase feeds an earlier one. Cycles are detected (Kahn's order) and reported, never followed. Availability `never` gives `no-available-time`, not an endless search.

## Approaches

- Option a, the bound's type decides (a reference positions, a fixed time only bounds): follows the earlier notes, but an entry with references on both sides has two positions. Rejected.
- **Option b, the side decides (chosen):** `from` = earliest start, `until` = latest end; groups span exactly their bounds.

For the computation:

- **A. Two passes over the reference order, built from propagators (chosen).** Forward in topological order, backward in reverse. Exact for an acyclic reference graph without capacity; one new TimeSet query.
- B. Simple Temporal Network with shortest paths. Needs fixed edge lengths; effort through availability has none. Rejected.
- C. Generic bound tightening to a fixpoint. Equal to A on an acyclic graph; needed only once cyclic rules are allowed, and then needs a guard against tightening forever. Deferred: A's propagators are its rules, only the loop changes.

## Spec

```json
{ "id": "B", "effort": "8h", "from": ["A.end", "2026-12-08"], "until": "M.start - 1d" }
{ "id": "C", "effort": "3h", "until": "M.start" }
{ "id": "M", "kind": "milestone", "until": "2026-12-18" }
{ "id": "P", "kind": "group", "from": "A.start", "until": "C.end" }
```

- Entry ids: letters, digits, `_` and `-` only (UUIDs and slugs fit); anything else is `invalid-spec`. The demo's `'Task 0'` ids are renamed.
- Reference grammar: `<id>[.start|.end][ (+|-) <duration>]`, with whitespace required on both sides of the sign. Ids contain no whitespace, so the split is unambiguous: `A.end + 2d` and `A - 1d` have offsets, `A-2d` is the id `A-2d` (an `unknown-ref` if no such entry). Bare `<id>` is `<id>.end` as today. The offset parses like effort; `mo` / `y` are `invalid-spec`. Formatting writes `A.end + 2d` / `A.end - 1d`, omitting a zero offset.
- `from` is no longer required. A PlannedSlot (task) or milestone needs at least one `from` or `until` bound, else `missing-bound` (replaces `missing-start`).
- `kind`: `task` (default), `group`, `milestone`.
  - `group`: no `effort` (given → `invalid-spec`), one PlannedSlot, at least one `from` and one `until` bound.
  - `milestone`: no `effort`, one PlannedSlot.
  - `task`: `effort` required, as today.
- Internally a group's and a milestone's PlannedSlot has `effort` zero; the spec omits it.

## Scheduling rules

Per PlannedSlot, by kind:

- **task, with `from`:** placed from its earliest start with `availability.take`, as today.
- **task, only `until`:** placed backwards from its latest end with `availability.takeBefore`, ending there.
- **milestone:** one ScheduledSlot with `start = end`, at its earliest start if it has a `from`, else at its latest end. Availability does not apply.
- **group:** one ScheduledSlot from its earliest start to its latest end, ignoring availability. If the end is before the start: `empty-group` problem, nothing placed.

A ScheduledSlot is not an Interval, so a milestone's `start = end` is allowed. References resolve as today: `X.start` is the first ScheduledSlot's start, `X.end` the last one's end, then the offset is added.

## Propagation

The reference graph orders entries (`state.order()`); a dependent comes after the entries it references.

Three phases:

1. **Forward pass** (topological order): earliest start and own latest end (fixed `until` and resolved `until` references) per PlannedSlot; tasks with a `from`, milestones with a `from` and groups are placed.
2. **Backward pass** (reverse order): latest end per PlannedSlot including its dependents' limits.
3. **Late placement** (topological order): entries without `from` (tasks, milestones) are placed at their full latest end, so an entry placed as late as possible moves earlier when a dependent needs it (C with `until: M.start` ends earlier if D, `from: C.end`, has an earlier deadline). Then their dependents are placed again from the new position. An `until` reference to such an entry resolves, in phase 1, against its position from its own `until` only (my call: avoids a cycle of computation; rare).

Resolution in phase 1:

- Placement uses the usable bounds. An entry that has `from` bounds but none usable (unknown, cyclic) gets `missing-bound` and is not placed; it does not fall back to late placement. Same for `until` on an entry without `from`.
- Cyclic members get `null` latest end and slack. Blocked entries are computed from what resolved.

**Backward pass** (reverse order). For each PlannedSlot of entry X, latest end = the earliest of:

1. its own latest end from the forward pass (fixed `until` and resolved `until` references);
2. for each dependent D with a `from` reference `X.<at> + offset`, with `t` = D's latest start − offset:
   - `at: end`, applied to every PlannedSlot of X: `t`;
   - `at: start`, applied to X's first PlannedSlot only: the end of `availability.take(t, effort)`, i.e. X must start by `t`.

A dependent's `until` reference to X (D must end by `X.start`) bounds D, not X: X keeps its position and D gets negative slack. This keeps propagation one-directional (no cycles through `until`).

Groups are the exception, since a group follows its children: a group passes on to the targets of its `until` references (minus their offsets) the earliest of its fixed `until` bounds and its dependents' limits, so a deadline after group P reaches C. It does not pass its resolved `until` references: those are its children's own ends, and passing them back would make every child critical. A group's `from` references impose no limit on their targets.

Then latest start = `availability.takeBefore(latestEnd, effort)`'s first start, and slack = `availability.measure(earliestStart, latestStart)`, negated when latest start is before earliest start. Open ends give `null` slack: an entry without `from` can always start earlier, so it is never critical. Milestones and groups use `latestStart = latestEnd` and elapsed time. An entry's slack is the minimum over its PlannedSlots; a group's slack is `null` (it is derived from its children).

Each rule above is one propagator. The passes call them in order; approach C would call the same propagators from a worklist.

**Output.** The Scheduler writes, besides `scheduled`, per entry: `latestEnd` (Instant | null, the latest end of its last PlannedSlot) and `slack` (Duration | null). Both are read-only for everyone else, like `scheduled`. An entry whose `latestEnd` or `slack` changed counts as `changed`, so the renderer refreshes its slack line and marking.

**Problems.**

- `late` stays: an entry's own `until` bound is missed. The message names the bound and the excess.
- `missing-bound`, `empty-group`: as above.
- Negative slack inherited from a dependent's deadline is not a separate problem; it shows in `slack` and on the chart.

## TimeSet

`set.takeBefore(end, amount, limit) -> Interval[] | null`: the mirror of `take`, filling `amount` backwards from `end`, Intervals returned in ascending order; `null` if the amount does not fit after `limit`. Same chunked search as `take`, search limit `SEARCH_LIMIT_YEARS` backwards.

## Planner

- `move` on an entry placed as late as possible (no `from`) rewrites its fixed `until` to the new end, keeping the duration; on others it rewrites the fixed `from` as today. With no fixed bound on that side, one is added.
- `resize` unchanged for tasks.
- Milestones: `move` only; `resize` is `invalid-edit`.
- Groups: neither; `move` and `resize` are `invalid-edit` (a group follows its children).
- `before-reference` compares the requested start with the resolved reference including its offset.

## Renderer

- **Slack line:** a thin line from a bar's end to its entry's `latestEnd`, when `slack` is positive and not `null`.
- **Critical:** bars of critical entries get the class `critical` (outline colour from a theme variable `--g-critical-color`).
- **Negative slack:** a `!` marker after the bar; hover text "`<slack>` late" with the slack formatted like effort.
- **Milestone:** a diamond at its instant. **Group:** a thin summary bar with end caps, not draggable.
- Arrows unchanged (derived from references).

## Testing

- `spec/`: offset parse/format round trip, negative offsets, `mo` in an offset rejected, `missing-bound`, group without effort, group with effort rejected, milestone.
- `time/`: `takeBefore` mirror cases of `take` (gaps, `never`, limit, far from the epoch).
- `core/scheduler`: offsets; ASAP vs ALAP placement; the four-entry example above (A, B, C, M, P) end to end; slack through availability with a weekend gap; negative slack inherited from a dependent's fixed `until`; critical path; `until` reference never moving its target; group span and `empty-group`; milestone at `from` and at `until`; cycle still reported.
- `core/scheduler`, termination: a seeded randomized test builds many States (random entries, kinds, references with offsets, cycles, unknown ids, availabilities including `never` and sparse weekly sets) and asserts that `schedule()` returns with problems, not a throw or hang, within a timeout.
- `spec/`: ids with spaces or other characters rejected; `A-2d` parsed as an id, `A - 2d` as an offset.
- `core/planner`: move of an ALAP entry rewrites `until`; milestone resize and group edits rejected; `before-reference` with an offset.
- Renderer: slack line geometry and critical class (pure functions where possible). Demo checked in a headless browser.

## Left to the builder

- Data structure of the per-PlannedSlot earliest/latest values during a run.
- How propagators are represented (functions, objects) as long as the passes only call them.
- Exact Bar geometry of diamond, summary bar, slack line and marker; theme colours.
- Whether `latestEnd` / `slack` live on the entry object or in a Scheduler result map read through the core (must not appear in the spec).
