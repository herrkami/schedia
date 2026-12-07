# Arbitration policies: design

> **Superseded** by `doc/dev/specs/2026-12-06-windows-design.md` (range model first); kept for its option analysis.

Branch: `refinement`. Follows the refinement step (`2026-12-06-refinement-design.md`).

## Intent

The scheduler and the planner settle conflicts between bounds, now and progress by rules chosen in code. The user wants these choices named and configurable, and no default that ranks progress or now above an ordinary bound. In particular, "not before now unless started" (in the planner and in the scheduler) must not be the default any more: an entry may sit where its bounds put it, and remaining effort before now is reported as a problem, as a missed `until` is.

This step makes the existing arbitrations configurable. A later step generalizes bounds into ranges (see Follow-ups); the option names here are chosen to map onto per-bound properties then.

## Goals

- Six options, each owned by the unit whose behaviour it decides (scheduler or planner). The unit defines names, values, defaults and validation; the chart only passes them through.
- Names that say which situation an option covers; values that say what happens.
- Defaults: now no longer outranks bounds (`overdueEffort: 'flag'`, `dragUnstartedBeforeNow: 'allowAndFlag'`); everything else keeps today's behaviour.
- Overdue effort is visible in the chart and reported as a problem.

## Non-goals

- Per-entry or per-bound configuration (`prefer`, locks, strength). Options are chart-wide.
- Soft `from` bounds; dragging an entry before its `from` reference. The scheduler keeps every `from` hard.
- Rewriting an offset by drag (the offset handle).
- Changing what a group is: a group still spans its bounds.

## Anti-goals

- A central policies module that scheduler, planner and render import. Option structure in the public API must not dictate the module hierarchy.
- Option names that need the docs to be understood (`now`, `mode`, booleans like `strict`).

## Approaches

1. **Options per unit, chart-wide** (chosen). Scheduler and planner each take an options object; the chart groups them as `scheduler` and `planner`. Covers most use cases; cheap.
2. Per entry or per bound in the plan data (`prefer`, locks). More expressive; needs the range model. Deferred.
3. Both: unit options as defaults, plan data overrides. The eventual target once 2 exists.

The user picked 1, with the remark that options attach to the unit they affect.

## Options

The first value is today's behaviour; **bold** marks the default.

### Scheduler

| Option | Values | Decides |
|---|---|---|
| `overdueEffort` | `'pushToNow'` \| **`'flag'`** | Remaining effort its bounds would place before now. `'pushToNow'`: it starts no earlier than now (today). `'flag'`: it is placed where its bounds put it, directly after its done part; the part before now is overdue effort. |
| `chooseLatestEndBy` | **`'ownUntilAndDependents'`** \| `'ownUntil'` | Whether a latest end also comes from what dependents need (and from a group's `until` passed to its children). `'ownUntil'`: only the entry's own `until` bounds; nothing is imposed backward, `latestEndSetBy` only ever names an `until`. |
| `placeWithoutFrom` | **`'asLateAsPossible'`** \| `'asEarlyAsPossible'` | Where a task or milestone without `from` goes. `'asLateAsPossible'`: ends by its latest end (today; needs an `until`). `'asEarlyAsPossible'`: starts at now; an `until` is then only a limit it may miss (`late`). |

### Planner

| Option | Values | Decides |
|---|---|---|
| `dragUnstartedBeforeNow` | `'stopAtNow'` \| **`'allowAndFlag'`** | A move or start-edge resize that would start a task with no done effort before now. `'stopAtNow'`: clamped to now (today). `'allowAndFlag'`: no now limit; the scheduler decides via `overdueEffort`. |
| `dragReferencing` | **`'addFixedFrom'`** \| `'moveReferencedAlong'` | A move of an entry whose `from` holds references. `'addFixedFrom'`: the reference stays and a fixed `from` at the new start is added beside it; the entry starts at the later of both (today). `'moveReferencedAlong'`: see below. |
| `resizeKeeps` | **`'donePercentage'`** \| `'doneEffort'` | What stays fixed when a resize changes a task's effort. `'donePercentage'`: `progress` stays (today). `'doneEffort'`: `progress` is rewritten so the done effort stays; done effort larger than the new effort becomes 100 %. |

### `moveReferencedAlong`

- The drag distance (new snapped start − scheduled start) travels up the `from` references of the moved entry's first PlannedSlot, transitively, to the roots: entries whose first PlannedSlot has a fixed `from`. Every fixed `from` of every root shifts by that distance. The moved entry's own bounds stay unchanged, unless it holds a fixed `from` itself, which shifts too.
- A path that ends in an entry without any `from` (placed against its `until`) shifts that entry's fixed `until` instead.
- Everything referencing a root follows through normal scheduling, siblings included. The user accepted this.
- No reference limit applies to the drag. Under `dragUnstartedBeforeNow: 'stopAtNow'`, the drag is clamped so that no shifted root without done effort starts before now.
- The grant's `changed` set includes every shifted root.
- Resizes ignore this option and keep `'addFixedFrom'`: a start-edge resize changes the effort, not the chain's position. (My call.)

### Details of the scheduler options

- `overdueEffort: 'flag'` also applies to tasks without `from`: the step that moves remaining effort placed before now forward to now is skipped. Slack of a task with `from` then uses earliest starts without now; a task without `from` keeps now as its slack reference, having no other earliest start. Milestones and groups have no effort and are unaffected.
- `placeWithoutFrom: 'asEarlyAsPossible'`: a task's done part ends at now and its remaining effort starts at now; a milestone sits at now. (My call: now is the only anchor such an entry has.)

### Interplay

`dragUnstartedBeforeNow: 'allowAndFlag'` with `overdueEffort: 'pushToNow'` is allowed: the drag passes, then the bar is placed at now. Documented, not prevented.

## Overdue effort

- Term: **overdue effort**, the remaining effort scheduled before now. Add it to the Terms in `architecture.md`.
- The scheduler sets `entry.overdueEffort` (Temporal.Duration, or null when none or under `'pushToNow'`) and reports one problem per task: code `overdue-effort`, message `<id> has <duration> of remaining effort before now`, `ids: [id]`.
- Render: the bar part from the end of the done part to now gets class `overdue-effort` and a label `<d> overdue`; hovering shows the hint `<name> has <d> of remaining effort before now: record progress or move it later.` Colours via a new theme variable.
- **Rename:** render's current "overdue" (ends after its latest end) becomes "late", matching the `late` problem: `overdueFrom` → `lateFrom`, `overdueLabel` → `lateLabel`, `overdueHint` → `lateHint`, `.overdue` → `.late`, `--g-overdue-color` → `--g-late-color`, etc. "Overdue" then has one meaning.

## Wiring

- `scheduler.js` exports `SCHEDULER_OPTIONS` (name → `{ values, default }`) and `schedulerOptions(given)` returning `{ options, problems }`: unknown keys and values become `invalid-option` problems and fall back to the default. `planner.js` does the same for `PLANNER_OPTIONS` / `plannerOptions`. Each unit owns its definitions; the only shared code is a generic `resolveOptions(unit, definitions, given)` in `src/core/options.js` that knows no option names.
- `schedule(state, now, options)`; placement functions receive the options they need as parameters.
- `new Planner(state, options)`; `Core` keeps both option sets, passes them on every `schedule` call (load, request, preview, setNow) and to the preview's Planner copy.
- `Core#configure({ scheduler, planner })`: validates, stores, reschedules, emits `change` with any `invalid-option` problems.
- Public API: `new Gantt(el, spec, { scheduler: {...}, planner: {...} })`; `updateOptions` with either key calls `core.configure`. Option problems are reported like load problems (console warning plus the `change` payload), never thrown.

## Demo

A demo chart with one select per option, to try the combinations. The demo uses only the public API.

## Tests

Per option, both values, in the owning unit's tests (`test/core/scheduler.test.js`, `test/core/planner.test.js`), plus:
- invalid key and invalid value → `invalid-option` problem, default used;
- `configure` reschedules and emits;
- `overdueEffort: 'flag'` with progress: done part placed, remaining effort directly after it, `overdueEffort` duration and problem; fully done task → none;
- `placeWithoutFrom: 'asEarlyAsPossible'` without any `until` → placed at now, no `missing-bound`;
- `moveReferencedAlong`: chain of three, two references (both roots shift), sibling follows, entry without `from` shifts its `until`, `changed` set;
- `resizeKeeps: 'doneEffort'`: grow, shrink, shrink below done → 100 %;
- render DOM tests for the overdue-effort mark and hint, and the renamed late mark.

## Docs

- `architecture.md`: the options, overdue effort, renamed late mark.
- `decisions.md`: options owned per unit; defaults put now below bounds; `dragAcrossBound` dropped (no soft `from` yet); `dragReferencing` values named after what a drag writes; "overdue" renamed "late".

## Left to the builder

- Exact theme colour and label placement of the overdue-effort mark.
- Where the `scheduler`/`planner` option problems surface in the demo.
- How placement receives options (single object or individual values).

## Follow-ups (not this step)

- **Range model:** each bound a range on a difference (`content.start − design.end ∈ [min, max]`), propagated as a Simple Temporal Network; one window per bar (room earlier, slack later); locks as `[x, x]`; strength (hard bound or `prefer`) decides stop vs flag per bound. Subsumes `dragReferencing` and the dropped `dragAcrossBound` as per-bound properties; chart options become defaults.
- Offset handle: drag the gap between two bars to rewrite an offset.
- A modifier key that flips `dragReferencing` for one drag.
- Hovering an arrow shows its bound (`start after end of Redesign website + 1d`).
- The progress interaction (user to revisit); the dead zone between the done part and now.
