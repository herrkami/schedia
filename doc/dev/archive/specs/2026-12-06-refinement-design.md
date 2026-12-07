# Refinement: now, clearer marks, interactive dragging

Status: design, 2026-12-06. Step 4 (contexts with capacity) is paused: the chart is usable as it is, and the missing features should come from using it. This step refines what steps 1–3 built. Their Terms still hold.

## Terms

Added to the Terms of steps 1–3. Use these names exactly.

| Term | Meaning |
| --- | --- |
| **now** | One instant for the whole chart: the clock when scheduling runs, unless set. |
| **done effort** | The part of an entry's effort its progress covers: `progress / 100 × total effort`. |
| **remaining effort** | Effort minus done effort. |
| **preview** | A trial edit: the Planner clamps it and the Scheduler runs on a copy of the State; nothing changes. |
| **limit** (of an edit) | The instant a clamped edit stops at, and the rule that sets it. |

## Intent

Three things bother in daily use: the chart has no idea of time passing (a half-done task from last week is not late), the slack and overdue marks need explaining, and a drag into a conflict only shows its verdict when the bar jumps back. The step also fixes one placement bug, lets the chart scroll as far as the entries reach, adds DOM tests and turns the demo into a showcase of what tempogatchi does now.

## Goals

1. **Now and remaining effort.** Only the remaining effort is placed from now on; progress stays a value set by hand.
2. **Sequential PlannedSlots.** An entry's PlannedSlots never overlap each other.
3. **Labelled marks.** Slack and overdue marks say what they are.
4. **Interactive dragging.** A drag stops at its limit and shows its consequences live.
5. **Scroll range** covering all entries, now and `bounds`.
6. **DOM tests** for the renderer.
7. **Demo** showing the current features.

## Non-goals

- Capacity, contexts, policies (step 4, paused).
- A `status` field (done / dropped).
- Public API redesign. The API gets designed once this step is done; legacy options are neither removed nor worked around here.
- An endless time axis and zooming (a later renderer step).
- Rescheduling on a timer as now advances.

## Anti-goals

- A preview that changes the State or emits `change` / `reject` events.
- Scheduling that depends on the real clock in tests: now must be settable.
- Renderer code that re-implements a Planner or Scheduler rule.

## Approaches (dragging)

The user picked approach 1.

1. **A trial request in the core** (picked): `Core.preview(edit)` clamps through the Planner and schedules a copy of the State; the renderer draws the result while dragging and sends the clamped edit on release. Rules stay in Planner and Scheduler; the host sees one edit per drag.
2. Real edits while dragging: live without new core API, but the host gets a burst of `change` events and intermediate edits, and cancelling a drag means undoing them.
3. The renderer clamps and moves dependents itself: quick, but copies Planner and Scheduler rules into the renderer, against the layering.

For the drag behaviour the user picked **stop at the limit** plus **live consequences** over "show the verdict, then snap back" (still a jump back).

## 1. Now and remaining effort

- `now`: an `Instant` on the State, `null` by default (the clock at each `schedule` run). Set through Core (`setNow(instant | null)`) and the facade option `now`. Not part of the StateSpec: it is not user data.
- Done effort is consumed in PlannedSlot order: the first PlannedSlots are done first. A PlannedSlot is fully done, partly done or not started.
- **Entry with `from`:** a PlannedSlot's done part is placed from its earliest start as today. Its remaining effort is placed from the later of now and the end of the done part. A gap between them is drawn like any gap between ScheduledSlots. A not-started PlannedSlot is placed from the later of now and its earliest start; a fully done one ignores now.
- **Entry without `from`:** the remaining effort is placed backwards from the latest end as today; if it would start before now, it starts at now and runs forward, past the latest end (late). The done part is placed backwards, ending where the remaining effort starts. A fully done PlannedSlot ignores now and is placed backwards from where the next PlannedSlot starts (the last one from the latest end), as today. *(Builder check, my call.)*
- **Backward pass:** a PlannedSlot's latest start is where its remaining effort starts when placed backwards to its latest end; its done effort lies before that. A `.start` limit from a dependent applies only to a PlannedSlot that has not started: one with done effort has started and meets it. *(Builder check, my call.)*
- **Slack** counts for the remaining effort: from the later of now and its earliest start (or the end of the done part) to its latest start. Now therefore acts as an earliest start of remaining effort, so an entry without `from` gets a slack too once it has a latest end. A fully done entry has slack `null`.
- **Milestones and groups** ignore now. A group still spans its children.
- References (`A.start`, `A.end`) resolve to the placed ScheduledSlots, done parts included.
- Dragging the progress handle works as before: more progress shrinks the remaining effort, and the bar's end moves earlier after release.
- **`setNow`** reschedules and reports the changed entries through `change`, like an edit. *(Builder check, my call.)* It is for tests, the demo and hosts showing the plan at another moment; `setNow(null)` returns to the clock. It never changes progress. With the clock, nothing reschedules as time passes until an edit, a load or `setNow` (no timer, see Non-goals).
- **Now line:** a vertical line across the chart at now, labelled "now". `scroll_to: 'today'` and the today button go to now.

## 2. Sequential PlannedSlots

An entry's PlannedSlots are placed in list order without overlapping: with `from`, a PlannedSlot starts no earlier than the previous one ends; without `from`, they are placed backwards and a PlannedSlot ends no later than the next one starts. This fixes entries without `from` overlapping themselves.

## 3. Labelled marks

Style "labelled marks" (mockup A):

- **Slack line:** dashed, from the bar's end to the latest end, ending in a short vertical tick at the latest end. Label above it: `+2d slack` (short duration form). If the label does not fit the line, it is left out; the hover text still says it.
- **Overdue:** the shade from the latest end to the bar's end (as now), labelled `1d late` inside when it fits. The line at the latest end reaches above the bar and is labelled with what sets the latest end: the own `until` bound as the spec writes it (`until Thu`, `until M.start - 1d`), or the dependent whose limit it is (`for C`). It names the immediate cause, not the end of the chain: a limit a group passes on names the group. On a tie, an own `until` bound wins over a dependent, then the first in list order. *(Builder check, my call.)* The Scheduler records this per entry; the name of that field is the builder's, consistent with the Terms.
- **Hover text** in one sentence per mark, saying what it means and what to do:
  - slack: "Review can start up to 2d later without missing an until."
  - overdue: "Polish ends 1d after its latest end (until Thu): shorten it or move it earlier."
- Colours from the theme (`--g-slack-line-color`, `--g-critical-color`, `--g-overdue-color`); labels small and muted for slack, critical colour for overdue. Both themes.

## 4. Interactive dragging

- **`Core.preview(edit)`** returns either a rejection (an edit that cannot be clamped, e.g. moving a group) or `{ edit, limit, entries }`:
  - `edit`: the edit clamped to the nearest position the Planner grants. Clamping applies to `before-reference` (the start stops at the latest `from` reference, offset included) and to `non-positive-effort` (a resize keeps at least one snap step). Clamping is new Planner logic; today it only validates.
  - **Now is a limit** for an entry that has not started: its start cannot be dragged before now (limit description `now`), since its remaining effort would be placed at now anyway. An entry with done effort moves freely; its remaining effort stays at or after now. *(Builder check, my call.)*
  - `until` bounds never clamp: lateness is allowed and shows as overdue in the preview.
  - `limit`: `null`, or the instant the edit stopped at and its description as in the `before-reference` message (`A.end + 1d`).
  - `entries`: the entries whose `scheduled`, `latestEnd` or `slack` would differ from the real State, with their new values. The renderer draws every other entry from the real State, so bars that stop being affected return. *(Builder check, my call.)*
  - The State is untouched and no event fires. The Planner already builds a tentative State for its cycle check; the preview reuses that pattern.
- **While dragging** (`Bars`): one preview per change of the snapped instant. The dragged bar is drawn at the clamped position; while clamped, the limit line lights up with its description. Every entry in `entries` is drawn at its previewed place with its marks, so dependents move along and new lateness shows before release.
- A drag edits what it does today: `move` and `resize` act on `planned[0]` and rewrite its `from` (or fixed `until` without `from`); done and remaining parts follow from the placement rules. The **progress handle** gets a preview too, so the bar's end moves live as progress changes. *(Builder check, my call.)*
- **On release:** the clamped edit is sent as a normal request. A drag that ends where it started sends nothing, and the previewed bars return to their state.
- Performance: a preview reschedules the whole chart. Expected to be fine for a few hundred entries (a guess); the builder measures it on the demo and, if a preview takes longer than a frame, runs at most one per animation frame.

## 5. Scroll range

The SVG is wide enough that every ScheduledSlot, now and the `bounds` option can be scrolled to in every view mode, with a margin of at least one viewport width on each side. The width is recomputed on render and when an edit extends the extent. The mechanism (the Viewport's `svgCenterPx` and anchor) is the builder's.

## 6. DOM tests

A DOM environment for Vitest (a dev dependency at least two weeks old, per decisions.md). Tests cover at least: a bar per kind, slack and overdue marks with labels, the now line, the popup opening on a click but not after a drag, and a drag stopping at its limit and moving a dependent in the preview. Layout calls the environment lacks (e.g. `getBBox`) are stubbed.

## 7. Demo

`index.html` becomes a showcase of the current features, organised by feature (entries and kinds, availability, references and slack, progress and now, dragging). Demo data is built relative to the current date so now is meaningful. Frappe leftovers that no longer fit may go (standing permission). It keeps using the current public API.

## Left to the builder

- Names of new fields and functions, consistent with the Terms.
- Where done/remaining placement lives in the scheduler's phases, as long as the rules above hold.
- The mechanism for the scroll range and the preview throttling.
- The DOM environment (happy-dom or jsdom).
- The demo's exact content and layout.
- Task order; each goal is independently shippable.
